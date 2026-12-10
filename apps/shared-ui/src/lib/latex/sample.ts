import main from "./sample/main.tex?raw";
import chapter from "./sample/chapter.tex?raw";
import { memoryProject } from "./project";
export function sampleProject() { return memoryProject([["main.tex", main], ["chapter.tex", chapter]]); }
