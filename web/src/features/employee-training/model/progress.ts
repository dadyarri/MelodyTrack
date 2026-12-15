export const trainingVersion = 1;

export interface GuideProgress {
  version: 1;
  completed: boolean;
  deferred: boolean;
  step: number;
}

export interface TrainingProgress {
  schemaVersion: 1;
  materialVersion: 1;
  staffId: string;
  guide: GuideProgress;
}

export function createProgress(staffId: string): TrainingProgress {
  return {
    schemaVersion: 1,
    materialVersion: trainingVersion,
    staffId,
    guide: { version: 1, completed: false, deferred: false, step: 0 },
  };
}

export function readProgress(value: unknown, staffId: string): TrainingProgress {
  if (value === undefined) return createProgress(staffId);
  if (
    typeof value !== "object" ||
    value === null ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 1 ||
    !("materialVersion" in value) ||
    value.materialVersion !== trainingVersion ||
    !("staffId" in value) ||
    value.staffId !== staffId
  ) {
    throw new Error("Training progress format is unsupported.");
  }

  // Older records contain demo completion and access-training fields. They do
  // not complete or defer the new real-interface guide.
  const guide = "guide" in value ? value.guide : undefined;
  if (
    guide !== undefined &&
    (typeof guide !== "object" ||
      guide === null ||
      !("version" in guide) ||
      guide.version !== 1 ||
      !("completed" in guide) ||
      typeof guide.completed !== "boolean" ||
      !("deferred" in guide) ||
      typeof guide.deferred !== "boolean" ||
      !("step" in guide) ||
      typeof guide.step !== "number" ||
      !Number.isInteger(guide.step) ||
      guide.step < 0)
  ) {
    throw new Error("Training guide progress format is unsupported.");
  }
  return {
    schemaVersion: 1,
    materialVersion: trainingVersion,
    staffId,
    guide: (guide as GuideProgress | undefined) ?? {
      version: 1,
      completed: false,
      deferred: false,
      step: 0,
    },
  };
}

export function mergeTrainingProgress(
  previous: TrainingProgress,
  next: TrainingProgress,
): TrainingProgress {
  if (previous.staffId !== next.staffId) throw new Error("Training accounts do not match.");
  return {
    ...next,
    guide: {
      version: 1,
      completed: previous.guide.completed || next.guide.completed,
      deferred: previous.guide.deferred || next.guide.deferred,
      step: Math.max(previous.guide.step, next.guide.step),
    },
  };
}
