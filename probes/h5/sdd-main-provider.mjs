// H5/T73：父会话 provider。脚本化地按用户 SDD Skill 的运行时路线推进：
// task.run(worker, background) -> task.wait -> bash(node --test) -> task.run(审查批次)
// -> task.wait(spec) -> task.wait(quality) -> 完成。
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai';

function messageText(message) {
  if (typeof message?.content === 'string') return message.content;
  if (Array.isArray(message?.content)) return message.content.map((block) => block?.text ?? '').join('');
  return '';
}

function lastToolResult(context) {
  const messages = context?.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === 'toolResult') return messageText(messages[index]);
  }
  return '';
}

function refsOf(text) {
  const refs = [];
  const runRe = /"runId"\s*:\s*"([^"]+)"/g;
  const attemptRe = /"attemptId"\s*:\s*"([^"]+)"/g;
  const runs = [...text.matchAll(runRe)].map((match) => match[1]);
  const attempts = [...text.matchAll(attemptRe)].map((match) => match[1]);
  for (let index = 0; index < Math.min(runs.length, attempts.length); index += 1) refs.push({ runId: runs[index], attemptId: attempts[index] });
  return refs;
}

function waitCall(ref) {
  return fauxAssistantMessage([fauxToolCall('task', { action: 'wait', runId: ref.runId, attemptId: ref.attemptId })], { stopReason: 'toolUse' });
}

export default function sddMainProvider(pi) {
  const faux = fauxProvider({
    provider: 'faux-h5',
    api: 'faux',
    models: [{ id: 'faux-1', reasoning: false, contextWindow: 200000 }],
  });
  pi.registerProvider(faux.provider);
  let step = 0;
  let reviewRefs = [];
  const next = (context) => {
    step += 1;
    const last = lastToolResult(context);
    if (step === 1) {
      return fauxAssistantMessage([fauxToolCall('task', {
        action: 'run', goal: 'Implement the approved plan', mode: 'background', deliveryId: 'drill',
        tasks: [{ agent: 'worker', task: 'Add sum() and a node:test covering 2+3', name: 'Implement', nodeId: 'implement-r1' }],
      })], { stopReason: 'toolUse' });
    }
    if (step === 2) {
      const ref = refsOf(last)[0];
      return ref === undefined ? fauxAssistantMessage('SDD_DRILL_FAILED no worker ref') : waitCall(ref);
    }
    if (step === 3) return fauxAssistantMessage([fauxToolCall('bash', { command: 'node --test sum.test.mjs' })], { stopReason: 'toolUse' });
    if (step === 4) {
      return fauxAssistantMessage([fauxToolCall('task', {
        action: 'run', goal: 'Independent review', mode: 'background', deliveryId: 'drill',
        tasks: [
          { agent: 'spec-reviewer', task: 'Check the approved plan is covered', name: 'SpecReview', nodeId: 'spec-r1' },
          { agent: 'quality-reviewer', task: 'Check implementation quality and tests', name: 'QualityReview', nodeId: 'quality-r1' },
        ],
      })], { stopReason: 'toolUse' });
    }
    if (step === 5) {
      reviewRefs = refsOf(last);
      return reviewRefs[0] === undefined ? fauxAssistantMessage('SDD_DRILL_FAILED no review refs') : waitCall(reviewRefs[0]);
    }
    if (step === 6) {
      return reviewRefs[1] === undefined ? fauxAssistantMessage('SDD_DRILL_FAILED missing quality ref') : waitCall(reviewRefs[1]);
    }
    if (step === 7) return fauxAssistantMessage('SDD_DRILL_DONE');
    if (step === 8) {
      return fauxAssistantMessage([fauxToolCall('task', {
        action: 'run', goal: 'Re-dispatch the same node', mode: 'background', deliveryId: 'drill',
        tasks: [{ agent: 'worker', task: 'Add sum() again', name: 'Implement', nodeId: 'implement-r1' }],
      })], { stopReason: 'toolUse' });
    }
    if (step === 9) {
      return fauxAssistantMessage(last.includes('SDD_NODE_ALREADY_DISPATCHED') ? 'SDD_REDISPATCH_REJECTED' : 'SDD_REDISPATCH_UNEXPECTED');
    }
    return fauxAssistantMessage(`SDD_DRILL_EXTRA step=${step}`);
  };
  faux.setResponses(Array.from({ length: 10 }, () => next));
}
