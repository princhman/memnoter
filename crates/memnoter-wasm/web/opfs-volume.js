import { Directory, Fd, Inode, OpenDirectory, wasi } from "./wasi/index.js";

const BLOCK_SIZE = 16 * 1024;
const HEADER_SIZE = 16;
const MAGIC = 0x31564e4d; // MNV1
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function readExact(handle, bytes, at) {
    if (handle.read(bytes, { at }) !== bytes.length) {
        throw new Error("Could not read the Memnoter OPFS volume");
    }
}

function writeExact(handle, bytes, at) {
    if (handle.write(bytes, { at }) !== bytes.length) {
        throw new Error("Not enough storage to write the Memnoter OPFS volume");
    }
}

function checksum(bytes, generation) {
    let hash = generation ^ 0x811c9dc5;
    for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
    return hash >>> 0;
}

function readManifest(handle) {
    const size = handle.getSize();
    if (size < HEADER_SIZE) return null;
    const header = new DataView(new ArrayBuffer(HEADER_SIZE));
    readExact(handle, new Uint8Array(header.buffer), 0);
    const generation = header.getUint32(4, true);
    if (header.getUint32(0, true) !== MAGIC || header.getUint32(8, true) !== size - HEADER_SIZE) {
        return null;
    }
    const bytes = new Uint8Array(size - HEADER_SIZE);
    readExact(handle, bytes, HEADER_SIZE);
    if (header.getUint32(12, true) !== checksum(bytes, generation)) return null;
    return { generation, tree: JSON.parse(decoder.decode(bytes)) };
}

function writeManifest(handle, generation, tree) {
    const bytes = encoder.encode(JSON.stringify(tree));
    const header = new DataView(new ArrayBuffer(HEADER_SIZE));
    header.setUint32(0, MAGIC, true);
    header.setUint32(4, generation, true);
    header.setUint32(8, bytes.length, true);
    header.setUint32(12, checksum(bytes, generation), true);
    writeExact(handle, bytes, HEADER_SIZE);
    handle.truncate(HEADER_SIZE + bytes.length);
    writeExact(handle, new Uint8Array(header.buffer), 0);
    handle.flush();
}

function collectReferences(tree, references) {
    for (const entry of tree) {
        if (entry.length === 2) {
            collectReferences(entry[1], references);
        } else {
            for (const slot of entry[2]) {
                if (slot !== null) references.add(slot);
            }
        }
    }
}

class VolumeEntries extends Map {
    constructor(volume) {
        super();
        this.volume = volume;
    }

    set(name, entry) {
        this.volume.dirty = true;
        return super.set(name, entry);
    }

    delete(name) {
        if (!super.delete(name)) return false;
        this.volume.dirty = true;
        return true;
    }
}

class VolumeDirectory extends Directory {
    constructor(volume, tree) {
        super(new VolumeEntries(volume));
        this.volume = volume;
        for (const entry of tree) {
            const [name, content, pages] = entry;
            this.contents.set(name, pages
                ? new VolumeFile(volume, content, pages)
                : new VolumeDirectory(volume, content));
        }
    }

    path_open() {
        return { ret: wasi.ERRNO_SUCCESS, fd_obj: new VolumeDirectoryFd(this) };
    }

    create_entry_for_path(path, isDirectory) {
        // OpenDirectory already validates and normalizes WASI paths. Resolve the
        // parent the same way for paths with dot components or a trailing slash.
        const parts = [];
        for (const segment of path.split("/")) {
            if (segment === "..") parts.pop();
            else if (segment !== "." && segment !== "") parts.push(segment);
        }
        const { ret, parent_entry: parent, filename, entry } =
            this.get_parent_dir_and_entry_for_path({ parts, is_dir: isDirectory }, true);
        if (!parent) return { ret, entry: null };
        if (entry) return { ret: wasi.ERRNO_EXIST, entry: null };
        const child = isDirectory
            ? new VolumeDirectory(this.volume, [])
            : new VolumeFile(this.volume, 0, []);
        parent.contents.set(filename, child);
        return { ret: wasi.ERRNO_SUCCESS, entry: child };
    }
}

class VolumeFile extends Inode {
    constructor(volume, size, pages) {
        super();
        this.volume = volume;
        this.size = size;
        this.pages = pages.slice();
        this.dirtyBlocks = new Map();
    }

    path_open(flags, rights, fdFlags) {
        if (flags & wasi.OFLAGS_TRUNC) this.resize(0);
        return {
            ret: wasi.ERRNO_SUCCESS,
            fd_obj: new OpenVolumeFile(this, rights, fdFlags),
        };
    }

    stat() {
        const stat = new wasi.Filestat(this.ino, wasi.FILETYPE_REGULAR_FILE, BigInt(this.size));
        stat.nlink = 1n;
        return stat;
    }

    readBlock(block, target, offset = 0) {
        const dirty = this.dirtyBlocks.get(block);
        if (dirty) {
            target.set(dirty.subarray(offset, offset + target.length));
        } else {
            const slot = this.pages[block];
            if (slot == null) target.fill(0);
            else readExact(this.volume.blocks, target, slot * BLOCK_SIZE + offset);
        }
    }

    read(offset, length) {
        const bytes = new Uint8Array(Math.min(length, Math.max(0, this.size - offset)));
        for (let done = 0; done < bytes.length;) {
            const position = offset + done;
            const inside = position % BLOCK_SIZE;
            const count = Math.min(bytes.length - done, BLOCK_SIZE - inside);
            this.readBlock(Math.floor(position / BLOCK_SIZE), bytes.subarray(done, done + count), inside);
            done += count;
        }
        return bytes;
    }

    write(offset, bytes) {
        if (bytes.length === 0) return;
        this.volume.dirty = true;
        this.size = Math.max(this.size, offset + bytes.length);
        for (let done = 0; done < bytes.length;) {
            const position = offset + done;
            const block = Math.floor(position / BLOCK_SIZE);
            const inside = position % BLOCK_SIZE;
            const count = Math.min(bytes.length - done, BLOCK_SIZE - inside);
            this.mutableBlock(block).set(bytes.subarray(done, done + count), inside);
            done += count;
        }
    }

    mutableBlock(block) {
        let bytes = this.dirtyBlocks.get(block);
        if (!bytes) {
            bytes = new Uint8Array(BLOCK_SIZE);
            this.readBlock(block, bytes);
            this.dirtyBlocks.set(block, bytes);
        }
        return bytes;
    }

    resize(size) {
        if (size === this.size) return;
        this.volume.dirty = true;
        if (size < this.size) {
            const blocks = Math.ceil(size / BLOCK_SIZE);
            this.pages.length = Math.min(this.pages.length, blocks);
            for (const block of this.dirtyBlocks.keys()) {
                if (block >= blocks) this.dirtyBlocks.delete(block);
            }
            if (size % BLOCK_SIZE !== 0) {
                this.mutableBlock(blocks - 1).fill(0, size % BLOCK_SIZE);
            }
        }
        this.size = size;
    }

    store() {
        for (const [block, bytes] of this.dirtyBlocks) {
            this.pages[block] = this.volume.writeBlock(bytes);
        }
        this.dirtyBlocks.clear();
        return [this.size, this.pages];
    }
}

class OpenVolumeFile extends Fd {
    constructor(file, rights, flags) {
        super();
        this.file = file;
        this.rights = rights;
        this.flags = flags;
        this.position = 0n;
    }

    fd_fdstat_get() {
        const stat = new wasi.Fdstat(wasi.FILETYPE_REGULAR_FILE, this.flags);
        stat.fs_rights_base = this.rights;
        return { ret: 0, fdstat: stat };
    }

    fd_fdstat_set_flags(flags) {
        this.flags = flags;
        return wasi.ERRNO_SUCCESS;
    }

    fd_filestat_get() {
        return { ret: 0, filestat: this.file.stat() };
    }

    fd_filestat_set_size(size) {
        this.file.resize(Number(size));
        return wasi.ERRNO_SUCCESS;
    }

    fd_allocate(offset, len) {
        const size = Number(offset + len);
        if (size > this.file.size) this.file.resize(size);
        return wasi.ERRNO_SUCCESS;
    }

    fd_seek(offset, whence) {
        if (whence === wasi.WHENCE_CUR) offset += this.position;
        else if (whence === wasi.WHENCE_END) offset += BigInt(this.file.size);
        else if (whence !== wasi.WHENCE_SET) return { ret: wasi.ERRNO_INVAL, offset: 0n };
        if (offset < 0 || offset > BigInt(Number.MAX_SAFE_INTEGER)) {
            return { ret: wasi.ERRNO_INVAL, offset: 0n };
        }
        this.position = offset;
        return { ret: 0, offset };
    }

    fd_tell() {
        return { ret: 0, offset: this.position };
    }

    fd_pread(size, offset) {
        return { ret: 0, data: this.file.read(Number(offset), size) };
    }

    fd_read(size) {
        const result = this.fd_pread(size, this.position);
        this.position += BigInt(result.data.length);
        return result;
    }

    fd_pwrite(bytes, offset) {
        if (!(this.rights & BigInt(wasi.RIGHTS_FD_WRITE))) {
            return { ret: wasi.ERRNO_BADF, nwritten: 0 };
        }
        this.file.write(Number(offset), bytes);
        return { ret: 0, nwritten: bytes.length };
    }

    fd_write(bytes) {
        if (this.flags & wasi.FDFLAGS_APPEND) this.position = BigInt(this.file.size);
        const result = this.fd_pwrite(bytes, this.position);
        this.position += BigInt(result.nwritten);
        return result;
    }

    fd_sync() {
        // JS publishes the whole command's database and file changes together.
        return wasi.ERRNO_SUCCESS;
    }
}

class VolumeDirectoryFd extends OpenDirectory {
    fd_fdstat_get() {
        const stat = new wasi.Fdstat(wasi.FILETYPE_DIRECTORY, 0);
        // wasi-libc masks requested open rights with the parent's inheriting
        // rights. This isolated mount grants its files full filesystem access.
        stat.fs_rights_base = stat.fs_rights_inherited = 0x0fffffffn;
        return { ret: 0, fdstat: stat };
    }

    fd_readdir_single(cookie) {
        if (cookie < 2n) return super.fd_readdir_single(cookie);
        // Keep the iterator stable as the core removes files during a scan.
        this.entries ??= [...this.dir.contents];
        const entry = this.entries[Number(cookie - 2n)];
        if (!entry) return { ret: 0, dirent: null };
        const [name, inode] = entry;
        return { ret: 0, dirent: new wasi.Dirent(cookie + 1n, inode.ino, name, inode.stat().filetype) };
    }
}

class RootDirectory extends VolumeDirectoryFd {
    fd_prestat_get() {
        return { ret: 0, prestat: wasi.Prestat.dir("/") };
    }
}

function serializeTree(directory) {
    const tree = [];
    for (const [name, child] of directory.contents) {
        tree.push(child instanceof VolumeDirectory
            ? [name, serializeTree(child)]
            : [name, ...child.store()]);
    }
    return tree;
}

export class OpfsVolume {
    static async open() {
        if (!navigator.storage?.getDirectory) {
            throw new Error("Memnoter needs Origin Private File System storage in a secure context");
        }
        const root = await navigator.storage.getDirectory();
        const directory = await root.getDirectoryHandle("memnoter-core", { create: true });
        const handles = [];
        try {
            for (const name of ["blocks", "tree-a", "tree-b"]) {
                const file = await directory.getFileHandle(name, { create: true });
                handles.push(await file.createSyncAccessHandle());
            }
            return new OpfsVolume(handles);
        } catch (error) {
            for (const handle of handles) handle.close();
            if (error.name === "NoModificationAllowedError") {
                throw new DOMException("Memnoter storage is already open in another tab", "WebStorageInUseError");
            }
            throw error;
        }
    }

    constructor([blocks, ...manifests]) {
        this.blocks = blocks;
        this.manifests = manifests;
        this.roots = manifests.map(readManifest);
        this.active = this.roots.findIndex(Boolean);
        if (this.roots[1] && (this.roots[0]?.generation ?? -1) < this.roots[1].generation) {
            this.active = 1;
        }
        if (this.active < 0) {
            if (blocks.getSize() > 0) {
                throw new Error("Memnoter storage has no valid filesystem manifest");
            }
            // Supply a recovery point before the first database migration.
            writeManifest(manifests[0], 0, []);
            this.roots[0] = { generation: 0, tree: [] };
            this.active = 0;
        }
        this.root = new VolumeDirectory(this, this.roots[this.active].tree);
        this.dirty = false;
    }

    preopen() {
        return new RootDirectory(this.root);
    }

    writeBlock(bytes) {
        while (this.occupied.has(this.nextSlot)) this.nextSlot += 1;
        const slot = this.nextSlot++;
        writeExact(this.blocks, bytes, slot * BLOCK_SIZE);
        return slot;
    }

    commit() {
        if (!this.dirty) return;

        // Never overwrite blocks referenced by either recoverable manifest.
        // Flush new blocks before publishing the next manifest in the other slot.
        this.occupied = new Set();
        for (const root of this.roots) {
            if (root) collectReferences(root.tree, this.occupied);
        }
        this.nextSlot = 0;
        const tree = serializeTree(this.root);
        this.blocks.flush();
        const next = this.active === 0 ? 1 : 0;
        const generation = this.roots[this.active].generation + 1;
        writeManifest(this.manifests[next], generation, tree);
        this.roots[next] = { generation, tree: structuredClone(tree) };
        this.active = next;
        this.dirty = false;
    }

    close() {
        this.blocks.close();
        for (const manifest of this.manifests) manifest.close();
    }
}
