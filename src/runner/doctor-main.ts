import { doctorLaunch } from '../runtime/doctor.ts';

const [launchDir, identityPath, resultPath, eventsPath] = process.argv.slice(2);
if (!launchDir) {
  console.error('usage: doctor-main.ts <launchDir> [identity.json] [result.json] [events.jsonl]');
  process.exit(2);
}

const report = doctorLaunch({
  launchDir,
  ...(identityPath === undefined ? {} : { identityPath }),
  ...(resultPath === undefined ? {} : { resultPath }),
  ...(eventsPath === undefined ? {} : { eventsPath }),
});
console.log(JSON.stringify(report, null, 2));
