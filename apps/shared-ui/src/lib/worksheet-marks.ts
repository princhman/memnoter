import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { call } from "./backend";
import { partOutline, type Bank } from "./question-bank";
import { queryClient } from "./query-client";
import { answerKey } from "./worksheet-session";
import { assertWritable, writeOperation } from "./write-lifecycle";

/** Scores are [marks, out of] by answer key; maximums are by part. */
export type Marks = { scores: Record<string, [number, number]>; maximums: Record<string, number> };
const NO_MARKS: Marks = { scores: {}, maximums: {} };
const marksKey = (moduleId: string) => ["worksheet-marks", moduleId] as const;

export function refreshMarks(moduleId?: string) {
  return queryClient.invalidateQueries({ queryKey: moduleId ? marksKey(moduleId) : ["worksheet-marks"] });
}

export function useMarks(moduleId: string) {
  return useQuery({
    queryKey: marksKey(moduleId), staleTime: 30_000, retry: false,
    queryFn: () => call<Marks>("worksheet_marks", { moduleId }),
  }).data ?? NO_MARKS;
}

export function useSetMark(moduleId: string, attemptId: string) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = async (revisionId: string, leafPartId: string, outOf: number, marks: number | null) => {
    const key = answerKey(attemptId, revisionId, leafPartId);
    await queryClient.cancelQueries({ queryKey: marksKey(moduleId) });
    queryClient.setQueryData<Marks>(marksKey(moduleId), (current = NO_MARKS) => {
      const scores = { ...current.scores };
      if (marks === null) delete scores[key];
      else scores[key] = [marks, outOf];
      return { scores, maximums: { ...current.maximums, [leafPartId]: outOf } };
    });
    try {
      await writeOperation(async permit => {
        assertWritable(permit);
        await call<Marks>("worksheet_mark", { moduleId, attemptId, revisionId, leafPartId, outOf, marks });
      });
      setErrors(({ [key]: _, ...rest }) => rest);
    } catch (error) {
      setErrors(current => ({ ...current, [key]: error instanceof Error ? error.message : String(error) }));
      await refreshMarks(moduleId);
    }
  };
  return { set, errors };
}

/** `lost` lists the questions, still in the bank, where any marks were dropped. */
export function worksheetScore(bank: Bank, marks: Marks, attemptId: string) {
  let given = 0; let outOf = 0; let unmarked = 0;
  const lost: string[] = [];
  for (const pin of bank.attempts[attemptId]?.questions ?? []) {
    const revision = bank.revisions[pin.revisionId];
    if (!revision) continue;
    let dropped = false;
    for (const part of partOutline(revision, "")) {
      if (!part.leaf) continue;
      const score = marks.scores[answerKey(attemptId, pin.revisionId, part.id)];
      if (!score) { unmarked++; continue; }
      given += score[0]; outOf += score[1];
      if (score[0] < score[1]) dropped = true;
    }
    if (dropped && bank.questions[pin.questionId]?.deleted === false) lost.push(pin.questionId);
  }
  return { given, outOf, unmarked, lost, label: unmarked ? `${unmarked} to mark` : outOf ? `${given}/${outOf}` : "" };
}
