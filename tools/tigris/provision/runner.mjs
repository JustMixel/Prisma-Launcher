import { withTimeout } from "./util/timeout.mjs";
import { StageError, ERROR_CODES, isTerminalStage } from "./contracts.mjs";

export async function runPipeline({ stages, ctx }) {
  let state = ctx.state;
  for (let guard = 0; guard < 32; guard += 1) {
    if (isTerminalStage(state.stage)) return state;
    const stage = stages.find((s) => s.name === state.stage);
    if (!stage) {
      throw new StageError({
        stage: state.stage,
        code: ERROR_CODES.UNKNOWN,
        message: `etapa desconocida: ${state.stage}`,
        retryable: false,
        blocked: true,
      });
    }
    ctx.log("stage", `start ${stage.name}`, { itemId: state.itemId, bucket: state.bucket });
    const next = await stage.run({ ...ctx, state });
    if (!next || typeof next !== "object" || !next.stage) {
      throw new StageError({
        stage: stage.name,
        code: ERROR_CODES.UNKNOWN,
        message: `etapa ${stage.name} devolvió estado inválido`,
        retryable: false,
      });
    }
    state = ctx.store.save({ ...next, timestamps: { ...(next.timestamps || {}), stageStartedAt: new Date().toISOString() } });
    ctx.log("stage", `done ${stage.name} -> ${state.stage}`, { itemId: state.itemId });
  }
  throw new StageError({
    stage: state.stage,
    code: ERROR_CODES.UNKNOWN,
    message: "pipeline excedió límite de transiciones",
    retryable: false,
    blocked: true,
  });
}

export async function runItem({ stages, ctx, timeoutMs }) {
  return withTimeout(runPipeline({ stages, ctx }), timeoutMs, () => new StageError({
    stage: ctx.state.stage,
    code: ERROR_CODES.ITEM_TIMEOUT,
    message: `item timeout tras ${Math.round(timeoutMs / 1000)}s`,
    retryable: true,
    diagnostics: { stage: ctx.state.stage, bucket: ctx.state.bucket },
  }));
}
