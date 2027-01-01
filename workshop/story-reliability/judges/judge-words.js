export const meta = {
  name: 'judge-words',
  description: 'Three fresh readers judge finished stories from their words alone',
  phases: [{ title: 'Read' }],
}
// args: { instructions: "<path of word-judge.md>", groups: [["<story file>", ...], ...], judges: 3, extra: "" }
// One reader reads every story of one group, so never put two versions of a story in the same group.
const STOP = { type: 'object', required: ['page', 'sentence', 'why', 'size'], properties: { page: { type: 'integer' }, sentence: { type: 'string' }, why: { type: 'string' }, size: { enum: ['big', 'small'] } } }
const RULE = { type: 'object', required: ['page', 'rule', 'sentence'], properties: { page: { type: 'integer' }, rule: { type: 'string' }, sentence: { type: 'string' } } }
const ONE = {
  type: 'object',
  required: ['story', 'retelling', 'stops', 'rules', 'score', 'why'],
  properties: {
    story: { type: 'string' },
    retelling: { type: 'object', required: ['wants', 'wrong', 'tried', 'fix', 'ends'], properties: { wants: { type: 'string' }, wrong: { type: 'string' }, tried: { type: 'string' }, fix: { type: 'string' }, ends: { type: 'string' } } },
    stops: { type: 'array', items: STOP },
    rules: { type: 'array', items: RULE },
    score: { type: 'number' },
    why: { type: 'string' },
  },
}
const SCHEMA = { type: 'object', required: ['answers'], properties: { answers: { type: 'array', items: ONE } } }
const runs = args.groups.flatMap((files, g) => Array.from({ length: args.judges || 3 }, (_, j) => ({ files, g, j })))
const out = await parallel(
  runs.map(({ files, g, j }) => () =>
    agent(
      `Read ${args.instructions} and follow it exactly. Then judge each of these stories on its own, one after the other, as if it were the only one: finish its answer before you open the next.\n${files.map((f) => `- ${f}`).join('\n')}\nOpen no other file, and search for nothing: you must not know where these stories come from. Return one answer for each story, in the form the instructions give. You are reader ${j + 1}.${args.extra ? `\n${args.extra}` : ''}`,
      { label: `reader ${g + 1}.${j + 1}`, phase: 'Read', schema: SCHEMA },
    ).then((r) => r && r.answers.map((a) => ({ ...a, judge: j + 1 }))),
  ),
)
return out.filter(Boolean).flat()
