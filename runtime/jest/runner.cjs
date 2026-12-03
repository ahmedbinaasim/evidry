// Given to Jest as its test runner. It starts the project's own runner (jest-circus unless the
// project chose another) and listens to what it does, noting what the results alone do not say:
// whether an error came from setting up or tearing down, from the test itself, or from something
// thrown outside the test. The reporter reads these notes from the marks folder.
const { appendFileSync, mkdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const { join } = require('node:path');

const marks = join(__dirname, 'marks');
const TIMED_OUT = /Exceeded timeout of/;

const fullName = (test) => {
  const names = [test.name];
  for (let at = test.parent; at && at.name !== 'ROOT_DESCRIBE_BLOCK'; at = at.parent) names.unshift(at.name);
  return names.join(' ');
};

const testsIn = (block) => block.children.flatMap((child) => (child.type === 'test' ? [child] : testsIn(child)));

function notes(testPath) {
  const file = join(marks, `${createHash('sha1').update(testPath).digest('hex')}.jsonl`);
  return (test, kind) => {
    try {
      mkdirSync(marks, { recursive: true });
      appendFileSync(file, `${JSON.stringify({ name: fullName(test), kind })}\n`);
    } catch {
      // Without a note the test is reported as failed, which is the cautious reading of a failure.
    }
  };
}

function listener(note) {
  return (event, state) => {
    if (event.name === 'hook_failure') {
      const { hook, test, describeBlock } = event;
      const kind = hook.type === 'beforeAll' || hook.type === 'beforeEach' ? 'before' : 'after';
      if (test) note(test, kind);
      else if (describeBlock && kind === 'before') for (const each of testsIn(describeBlock)) note(each, kind);
    } else if (event.name === 'test_fn_failure') {
      note(event.test, TIMED_OUT.test(String(event.error?.message ?? event.error)) ? 'timeout' : 'body');
    } else if (event.name === 'error' && state.currentlyRunningTest) {
      note(state.currentlyRunningTest, 'outside');
    }
  };
}

module.exports = async function evidryRunner(globalConfig, config, environment, runtime, testPath, ...rest) {
  const loaded = require(process.env.EVIDRY_JEST_RUNNER);
  const base = loaded.default ?? loaded;
  // The runner adds the environment's own handler to its list of them, so ours goes in front of it.
  const own = environment.handleTestEvent?.bind(environment);
  const ours = listener(notes(testPath));
  environment.handleTestEvent = async (event, state) => {
    ours(event, state);
    if (own) await own(event, state);
  };
  return base(globalConfig, config, environment, runtime, testPath, ...rest);
};
