"use client";
import type { IhkExamFocus, IhkExamFocusTopic, IhkExamFocusWeight } from "@/lib/api";
import {
  clampWeightLevel,
  riskMeta,
  splitMainFocus,
  WEIGHT_LEVEL_MAX,
  weightMetricLabel,
} from "@/lib/exam-focus";

interface ExamFocusSectionProps {
  focus?: IhkExamFocus | null;
}

const SEGMENTS = Array.from({ length: WEIGHT_LEVEL_MAX }, (_, i) => i + 1);

export function ExamFocusSection({ focus }: ExamFocusSectionProps) {
  const mainFocus = focus?.mainFocus?.length ? focus.mainFocus : splitMainFocus(focus?.mainFocusRaw);
  const topics = focus?.topics ?? [];
  const weights = focus?.weights ?? [];

  return (
    <section className="exam-focus" aria-labelledby="exam-focus-title">
      <div className="section-h">
        <h2 className="section-h__title" id="exam-focus-title">
          Prüfungsschwerpunkte
        </h2>
      </div>

      <div className="exam-focus__grid">
        <article className="exam-focus__panel exam-focus__panel--main">
          <h3 className="exam-focus__heading">Hauptschwerpunkte</h3>
          {mainFocus.length ? (
            <ul className="focus-chips" aria-label="Hauptschwerpunkte der mündlichen Prüfung">
              {mainFocus.map((item) => (
                <li key={item} className="focus-chip">
                  {item}
                </li>
              ))}
            </ul>
          ) : (
            <p className="exam-focus__empty">Nicht hinterlegt.</p>
          )}
        </article>

        <article className="exam-focus__panel exam-focus__panel--topics">
          <h3 className="exam-focus__heading">Themengebiete und Risikoeinstufung</h3>
          {topics.length ? (
            <ul className="focus-topics">
              {topics.map((topic) => (
                <TopicRow key={topic.id ?? topic.sortOrder} topic={topic} />
              ))}
            </ul>
          ) : (
            <p className="exam-focus__empty">Keine Themengebiete hinterlegt.</p>
          )}
        </article>

        <article className="exam-focus__panel exam-focus__panel--weights">
          <h3 className="exam-focus__heading">Prüfungsgewichtung und Trend</h3>
          {weights.length ? (
            <ul className="focus-weights">
              {weights.map((weight) => (
                <WeightRow key={weight.id ?? weight.sortOrder} weight={weight} />
              ))}
            </ul>
          ) : (
            <p className="exam-focus__empty">Keine Gewichtungsdaten hinterlegt.</p>
          )}
        </article>
      </div>
    </section>
  );
}

function TopicRow({ topic }: { topic: IhkExamFocusTopic }) {
  const risk = riskMeta(topic.riskLevel);
  const levelText = risk.level === null ? "Nicht hinterlegt" : `${risk.label} (${risk.level}/5)`;
  return (
    <li className="focus-topic" data-testid={`focus-topic-${topic.sortOrder}`}>
      <div className="focus-topic__head">
        <span className="focus-topic__name">{topic.name}</span>
        <span
          className={`focus-risk ${risk.className}`}
          aria-label={`Risikostufe ${levelText}`}
        >
          <span className="focus-risk__text">{levelText}</span>
          <span className="focus-scale" aria-hidden="true">
            {SEGMENTS.map((segment) => (
              <span
                key={segment}
                className={`focus-scale__segment${
                  risk.level !== null && segment <= risk.level ? " is-filled" : ""
                }`}
              />
            ))}
          </span>
        </span>
      </div>
      {topic.reason && <Reason text={topic.reason} />}
    </li>
  );
}

function WeightRow({ weight }: { weight: IhkExamFocusWeight }) {
  const level = clampWeightLevel(weight.weightLevel);
  const metric = weightMetricLabel(weight.metric);
  return (
    <li className="focus-weight" data-testid={`focus-weight-${weight.sortOrder}`}>
      <div className="focus-weight__head">
        <span className="focus-weight__name">{weight.area}</span>
        <span className="focus-weight__level">
          {metric}: {weight.weightLevel === null ? "Nicht hinterlegt" : `Stufe ${level}/${WEIGHT_LEVEL_MAX}`}
        </span>
      </div>
      <span
        className="weight-scale"
        role="img"
        aria-label={`${metric} Stufe ${weight.weightLevel ?? "nicht hinterlegt"} von ${WEIGHT_LEVEL_MAX}`}
      >
        {SEGMENTS.map((segment) => (
          <span
            key={segment}
            className={`weight-scale__segment${segment <= level ? " is-filled" : ""}`}
          />
        ))}
      </span>
      {weight.weightRaw && (
        <span className="focus-weight__raw" title="Originalwert aus der Quelle">
          Original: {weight.weightRaw}
        </span>
      )}
      {weight.trend && (
        <p className="focus-weight__trend">
          <span className="focus-weight__trend-label">Erwartbarer Trend:</span> {weight.trend}
        </p>
      )}
    </li>
  );
}

function Reason({ text }: { text: string }) {
  if (text.length <= 110 && !text.includes("\n")) {
    return <p className="focus-topic__reason">{text}</p>;
  }
  return (
    <details className="focus-topic__reason-details">
      <summary>Begründung anzeigen</summary>
      <p className="focus-topic__reason">{text}</p>
    </details>
  );
}
