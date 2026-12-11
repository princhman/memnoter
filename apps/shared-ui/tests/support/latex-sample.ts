import main from "../fixtures/latex/main.tex?raw";
import chapter from "../fixtures/latex/chapter.tex?raw";
import { memoryProject } from "../../src/lib/latex/project";
export function sampleProject() { return memoryProject([["main.tex", main], ["chapter.tex", chapter]]); }
