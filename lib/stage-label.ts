type StageFields = { stage: string; latestFundingLabel: string; latestFundingDate: string | null };

/**
 * "Series B, 2021": the stage with the year of that round. No year when the
 * date is unknown or belongs to a newer raise whose round nobody stated.
 * Empty when we have no stage.
 */
export function stageWithYear(company: StageFields) {
  const stage = company.stage.trim();
  if (!stage || /^not published$/i.test(stage)) return "";
  if (stage === "Accelerator") return company.latestFundingLabel || stage;
  const year = company.latestFundingDate?.match(/^\d{4}/)?.[0];
  const sameRound = company.latestFundingLabel.toLowerCase().includes(stage.toLowerCase());
  return year && sameRound ? `${stage}, ${year}` : stage;
}
