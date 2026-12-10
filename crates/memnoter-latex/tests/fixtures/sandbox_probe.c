#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <libgen.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc == 1) return 0; /* executable positive control */
    if (argc != 3) return 2;
    int result = -1;
    if (strcmp(argv[1], "read") == 0) {
        int fd = open(argv[2], O_RDONLY);
        if (fd >= 0) { char byte; result = read(fd, &byte, 1) == 1 ? 0 : -1; close(fd); }
    } else if (strcmp(argv[1], "write") == 0) {
        int fd = open(argv[2], O_WRONLY | O_CREAT | O_TRUNC, 0600);
        if (fd >= 0) { result = write(fd, "x", 1) == 1 ? 0 : -1; close(fd); }
    } else if (strcmp(argv[1], "exec") == 0) {
        if (chdir(dirname(argv[2])) != 0) return 3;
        execl("./tectonic-biber", "./tectonic-biber", (char *)NULL);
    } else if (strcmp(argv[1], "chdir") == 0) {
        result = chdir(argv[2]);
    } else if (strcmp(argv[1], "network") == 0) {
        int fd = socket(AF_INET, SOCK_STREAM, 0);
        if (fd >= 0) {
            struct sockaddr_in address = {0};
            address.sin_family = AF_INET;
            address.sin_port = htons(atoi(argv[2]));
            inet_pton(AF_INET, "127.0.0.1", &address.sin_addr);
            result = connect(fd, (struct sockaddr *)&address, sizeof(address));
            int saved_errno = errno;
            close(fd);
            errno = saved_errno;
        }
    } else if (strcmp(argv[1], "fork") == 0) {
        pid_t child = fork();
        if (child == 0) _exit(0);
        if (child > 0) { waitpid(child, NULL, 0); result = 0; }
    }
    if (result == 0) return 0;
    fprintf(stderr, "%s: %s\n", argv[1], strerror(errno));
    return errno == EPERM || errno == EACCES ? 77 : 3;
}
