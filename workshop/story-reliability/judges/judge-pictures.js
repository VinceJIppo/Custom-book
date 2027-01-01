export const meta = {
  name: 'judge-pictures',
  description: 'Two fresh judges answer the yes or no questions of each picture',
  phases: [{ title: 'Look' }],
}
// args: { instructions: "<path of picture-judge.md>", batches: ["<a JSON file: [{ name, file, words, ask: [] }, ...]>", ...], judges: 2 }
const ONE = {
  type: 'object',
  required: ['picture', 'seen', 'answers', 'other'],
  properties: {
    picture: { type: 'string' },
    seen: { type: 'string' },
    answers: { type: 'array', items: { type: 'object', required: ['question', 'how', 'answer'], properties: { question: { type: 'string' }, how: { type: 'string' }, answer: { enum: ['yes', 'no', 'cannot tell'] } } } },
    other: { type: 'array', items: { type: 'string' } },
  },
}
const SCHEMA = { type: 'object', required: ['answers'], properties: { answers: { type: 'array', items: ONE } } }
const runs = args.batches.flatMap((batch, b) => Array.from({ length: args.judges || 2 }, (_, j) => ({ batch, b, j })))
const out = await parallel(
  runs.map(({ batch, b, j }) => () =>
    agent(
      `Read ${args.instructions} and follow it exactly. Then judge these pictures one at a time, each on its own: open one with the Read tool, write its whole answer, then open the next. They are listed in ${batch}, each with its words and its questions. Open no other file and search for nothing.\nReturn one answer for each picture, in the form the instructions give.`,
      { label: `judge ${b + 1}.${j + 1}`, phase: 'Look', schema: SCHEMA },
    ).then((r) => r && r.answers.map((a) => ({ ...a, judge: j + 1 }))),
  ),
)
return out.filter(Boolean).flat()
