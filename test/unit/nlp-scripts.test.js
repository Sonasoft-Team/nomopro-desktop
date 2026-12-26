const assert = require("assert");
const { spawnSync } = require("child_process");
const { scripts, train } = require("../../src/main/nlp")._test;

const python = ["python3", "python"].find((p) => spawnSync(p, ["--version"]).status === 0);
const run = (script) => spawnSync(python, ["-c", script], { encoding: "utf8" });

// Block text comes from the opened project: it must stay text, whatever it holds.
const ATTACKS = [
  '\\"""+str(print("INJECTED"))+"""',
  '"""+str(print("INJECTED"))+"""',
  '\\""")\nprint("INJECTED")\n("""',
  'x\\',
  'line\r\nbreak \u2028 "quoted" \\n emoji 😀 \ud800',
];

describe("NLP Python scripts", function () {
  this.timeout(60000);
  before(function () {
    if (!python) this.skip();
  });
  afterEach(() => train([]));

  for (const [name, make] of [
    ["sentiment", scripts.sentiment],
    ["entities", scripts.entities],
    ["classify", scripts.classify],
    ["similarity, first text", (t) => scripts.similarity(t, "a")],
    ["similarity, second text", (t) => scripts.similarity("a", t)],
    ["classify, trained examples", (t) => (train([{ label: t, examples: [t] }]), scripts.classify("a"))],
  ]) {
    it(`${name}: never runs the text`, () => {
      for (const text of ATTACKS) {
        const { stdout, stderr } = run(make(text));
        assert(!/^INJECTED/m.test(stdout), `ran: ${JSON.stringify(text)}`);
        assert(!/SyntaxError/.test(stderr), `${JSON.stringify(text)}: ${stderr}`);
      }
    });
  }

  it("still gives the right answers", () => {
    assert.strictEqual(JSON.parse(run(scripts.similarity('Say "hi" \\ 😀', 'say "HI" \\ 😀')).stdout), 1);
    train([{ label: 'greet "x"', examples: ["hello there"] }]);
    assert.strictEqual(JSON.parse(run(scripts.classify("Hello THERE friend")).stdout), 'greet "x"');
  });
});
