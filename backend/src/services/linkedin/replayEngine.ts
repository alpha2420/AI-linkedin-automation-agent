import type { StepResult } from './executionStateMachine';

export interface ReplayEvent {
  timestamp: string;
  type: 'action' | 'state_check' | 'navigation' | 'error';
  name: string;
  details?: any;
}

/**
 * Buffers and builds an explainable timeline of execution steps during a LinkedIn campaign run.
 * Tracks both the generic ReplayEvent stream (for replay/debugging) and the structured StepResult
 * list (for the EXEC_STEP / EXEC_SUMMARY state machine log).
 */
export class ExecutionTracker {
  private events: ReplayEvent[] = [];
  private steps: StepResult[] = [];

  constructor(
    public userId: string,
    public campaignId: string,
    public prospectId: string,
    public prospectName: string
  ) {}

  /**
   * Record a navigation, state check, action, or error occurrence.
   */
  public record(type: 'action' | 'state_check' | 'navigation' | 'error', name: string, details?: any): void {
    this.events.push({
      timestamp: new Date().toISOString(),
      type,
      name,
      details
    });
  }

  /**
   * Store a structured state-machine step result (emitted by executor.ts via emitStep).
   */
  public recordStep(step: StepResult): void {
    this.steps.push(step);
  }

  /**
   * Retrieve all buffered replay events.
   */
  public getEvents(): ReplayEvent[] {
    return this.events;
  }

  /**
   * Retrieve all recorded step results in order.
   */
  public getSteps(): StepResult[] {
    return this.steps;
  }
}
