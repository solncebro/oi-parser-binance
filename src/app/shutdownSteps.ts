import type { ShutdownStep, ShutdownStepFailureHandler } from "./shutdownSteps.types.js";

async function runShutdownStepList(stepList: ShutdownStep[], onStepFailed: ShutdownStepFailureHandler): Promise<void> {
  for (const step of stepList) {
    try {
      await step.run();
    } catch (error) {
      onStepFailed(step.label, error);
    }
  }
}

export { runShutdownStepList };
