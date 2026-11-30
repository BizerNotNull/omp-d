import { Fragment, type CSSProperties } from "react";
import { magicKeywordGradients, magicKeywordRanges } from "@/lib/omp/magic-keywords";
import { skillReferenceRanges } from "@/lib/omp/skill-references";

export function PromptText({ text }: { text: string }) {
  const ranges = magicKeywordRanges(text);
  const references = skillReferenceRanges(text);
  const highlights = references.length === 0 ? ranges : [...references, ...ranges.filter(
    ({ from, to }) => !references.some((reference) => from < reference.to && to > reference.from),
  )].sort((a, b) => a.from - b.from);
  let end = 0;
  return <>{highlights.map((range) => {
    const prefix = text.slice(end, range.from);
    end = range.to;
    if ("nameFrom" in range) {
      return <Fragment key={range.from}>{prefix}<span className="skill-reference">
        <span className="skill-reference-source">{text.slice(range.from, range.nameFrom)}</span>
        <span className="skill-reference-icon" aria-hidden="true" />
        <span className="skill-reference-name">{text.slice(range.nameFrom, range.nameTo)}</span>{text.slice(range.nameTo, range.to)}
      </span></Fragment>;
    }
    return <Fragment key={range.from}>{prefix}<span
      className="magic-keyword"
      data-keyword={range.word}
      style={{ "--keyword-gradient": magicKeywordGradients[range.word] } as CSSProperties}
    >{text.slice(range.from, range.to)}</span></Fragment>;
  })}{text.slice(end)}</>;
}

