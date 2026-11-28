import { CommandJournal, type ReconciliationDecision } from '../runtime/command-journal.ts';

const [commandsPath, commandId, decision, confirmedBy, ...reasonParts] = process.argv.slice(2);
if (!commandsPath || !commandId || !decision || !confirmedBy) {
  console.error('usage: reconcile-main.ts <commands.jsonl> <commandId> <abandon|unknown> <confirmedBy> <reason>');
  process.exit(2);
}
if (decision !== 'abandon' && decision !== 'unknown') {
  console.error('decision must be abandon or unknown');
  process.exit(2);
}

const journal = new CommandJournal(commandsPath);
const record = journal.reconcile(commandId, decision as ReconciliationDecision, confirmedBy, reasonParts.join(' ').trim());
console.log(JSON.stringify(record, null, 2));
