import { computeAdmissionHistory, formatAdmissions, compareAdmissionOrder } from "../theory/admissions.js";
import { complementField } from "../theory/fields.js";
import { crystallizationSupport } from "../theory/inference.js";

// The clock describes the current section. The paper experiment always
// compares the entire piece against its original, declared pitch collection.
export function admissionView(notes, analysis, activeField, time, keySince, normalizedActivity) {
  const shadow = complementField(activeField);
  const admissions = computeAdmissionHistory(notes, shadow, time, { since: keySince });
  const reference = analysis?.field?.pcs;
  const originalShadow = reference?.length ? complementField(reference) : shadow;
  const separate = reference?.length && (keySince > 0 || shadow.length !== originalShadow.length ||
    shadow.some(pc => !originalShadow.includes(pc)));
  const original = separate ? computeAdmissionHistory(notes, originalShadow, time) : admissions;
  const crystallization = crystallizationSupport({
    activityNormalized: normalizedActivity,
    shadowField: originalShadow,
    admittedPcs: original.admittedPcs,
    latentCenter: analysis?.latentCenter
  });

  const expected = analysis?.shadowAdmissionOrder;
  let order = "";
  if (expected?.length) {
    const match = compareAdmissionOrder(original, expected);
    order = match.complete ? "Canonical admission sequence complete."
      : match.exactSoFar ? `Matches canonical order through ${match.matchedPrefix}/${expected.length}.`
      : `Observed order diverges after ${match.matchedPrefix}/${expected.length}.`;
    if (separate) order = `Original field · ${formatAdmissions(original.ordered, false)}. ${order}`;
  }
  if (!expected?.length || separate) {
    const scope = keySince > 0 ? `Since ${keySince.toFixed(2)} s` : "Current field";
    const count = `${scope} · ${admissions.uniqueCount}/${admissions.shadowSize} shadow classes admitted.`;
    order = order ? count + " " + order : count;
  }
  return { admissions, crystallization, order, separate };
}
