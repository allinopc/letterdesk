export interface MutationOutcome<T> {
  item: T;
  status: "success" | "failed" | "unknown" | "not-sent";
}

export function canClearBatchInput<T>(outcomes: readonly MutationOutcome<T>[], stopped: boolean): boolean {
  return !stopped && outcomes.every((outcome) => outcome.status === "success");
}

/** Executes a fixed snapshot serially; transport/5xx outcomes are never mislabeled as success. */
export async function runSequentialMutations<T>(
  items: readonly T[],
  send: (item: T) => Promise<Response>,
  shouldStop: () => boolean = () => false,
): Promise<{ outcomes: MutationOutcome<T>[]; stopped: boolean }> {
  const outcomes: MutationOutcome<T>[] = [];
  let stopped = false;
  for (const item of items) {
    if (shouldStop()) {
      stopped = true;
      break;
    }
    try {
      const response = await send(item);
      outcomes.push({ item, status: response.ok ? "success" : response.status >= 500 ? "unknown" : "failed" });
    } catch {
      outcomes.push({ item, status: "unknown" });
    }
  }
  return { outcomes: [...outcomes, ...items.slice(outcomes.length).map((item) => ({ item, status: "not-sent" as const }))], stopped };
}
