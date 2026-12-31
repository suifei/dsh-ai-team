# @suifei/human-intent

人类随口说了一句话，你给几个选项，它告诉你选的是哪一项。

```js
import { decide } from '@suifei/human-intent';

const question = {
	instructions: '程序做好了方案，正在等用户答复。用户同意吗？',
	criteria: { agree: '同意，没有别的要求', refuse: '不同意，或者先不做', other: '别的：提问、提要求、说别的事' },
	words: { agree: ['@confirm', '@yes', '@go'], refuse: '@no' },
};

decide('行，就这么办', question);          // → { pick: 'agree', by: 'words', more: false }
decide('先不用了，谢谢', question);        // → { pick: 'refuse', by: 'words', more: false }
decide('好的，日期用斜杠', question);      // → { pick: null, by: null }
```

- **先照词认**，二十种语言的口语都认得，当场就有答案，不联网、没有依赖。
- **认不得的，可以交给你接的模型**。不接也能用，回答就是“不知道”。
- **从来不猜**。拿不准就说不知道，不会把“不要停”听成“停”。

## 只有一个函数

```ts
decide(内容, 题目)                    // 当场返回 { pick, by, more }
await decide(内容, 题目, { llm })     // 词认不得的，去问模型
```

题目完全由你写，库里没有写死任何业务。

| 题目里的字段 | |
|---|---|
| `criteria` | 有哪几个选项：`{ 名字: 说明 }`，不需要说明的写 `['main', 'dev']` 也行。最好有一项放“别的”，让模型有地方可选。 |
| `words` | 每个选项认哪些说法：你自己的词，或者下面表里的意思。没写的选项，认它的名字。 |
| `ignore` | 说不说都一样的词，比如正在谈的那样东西的名字。 |
| `instructions` | 问的是什么，在什么场合。给模型看的，不接模型可以不写。 |

| 结果里的字段 | |
|---|---|
| `pick` | 选中的那一项；`null` 是不知道。 |
| `by` | `'words'` 是照词认的，`'llm'` 是模型答的；`null` 是没有答案。 |
| `more` | 照词认的才有：除了这个意思，还说了别的。 |
| `said`、`probability`、`error` | 问过模型才有：它的原话、选中那一项的概率（决策服务才给）、出了什么错。 |

题目写错了会当场抛 `TypeError`，比如 `words` 里写了没有的选项。别的情况都不抛错：模型连不上、答得不成样子，都是“不知道”，原因在 `error` 里。

## 现成的意思

写在 `words` 和 `ignore` 里，二十种语言的说法一起认：英、中（简繁粤）、日、韩、西、法、德、葡、意、俄、越、印尼、土、阿、波兰、波斯、荷、乌克兰、泰、印地。

| 写法 | 意思 | 比如 |
|---|---|---|
| `@confirm` | 明确批准 | 确认、批准、我同意、approved、I agree |
| `@yes` | 口头答应。夸一句、交给你定也算 | 好、行、可以、没问题、你定、ok、sounds good、👍 |
| `@go` | 开始做，接着做 | 继续、做吧、go ahead、do it |
| `@no` | 不，或者现在不 | 不行、算了、以后再说、nope、not now、👎 |
| `@stop` | 停下 | 停、暂停、别做了、stop、halt |
| `@wait` | 等一下 | 等等、稍等、够了、hold on |
| `@none` | 没有 | 无、暂无、none、n/a |

重要的事只用 `@confirm`，随口的“好”就不算数了。

### 还说了别的

平常要整句话只有这一个意思才算。有的意思，开口说了就该算，后面加上 ` …`：

```js
const stopping = { criteria: ['stop', 'other'], words: { stop: ['@stop …', '@wait'] }, ignore: ['@yes'] };

decide('停一下，我看看日志', stopping);     // → { pick: 'stop', by: 'words', more: true }
decide('内存不够了，先停下', stopping);     // → { pick: 'stop', by: 'words', more: true }
decide('好，停', stopping);                 // → { pick: 'stop', by: 'words', more: false }
decide('等一下，刚才改了什么？', stopping);  // → { pick: null, by: null }
decide('改成点停止按钮就暂停', stopping);    // → { pick: null, by: null }
```

带 ` …` 的，第一句就说的算，先用一句短话说了原因再说的也算；`more` 是 `true`，提醒你后面还有话要看。

### 从几个名字里选

```js
const which = { criteria: ['main', 'dev', 'release-1.2'], ignore: ['用', '分支', 'use', 'branch', 'main branch'] };

decide('用 dev 吧', which);                 // → { pick: 'dev', by: 'words', more: false }
decide('the main branch is dev', which);    // → { pick: 'dev', by: 'words', more: false }
decide('main 还是 dev？', which);           // → { pick: null, by: null }
decide('不要 dev', which);                  // → { pick: null, by: null }
```

## 接一个模型兜底

`llm` 是你写的一个函数：库把题写好交给它，它去问模型，把回答带回来。**地址、钥匙、重试都在你的程序里，库不联网，也不收这些东西。**

不要求有专门的决策模型，普通的大模型就行：它只要回一个选项的名字，库会把名字认出来。

```js
// myModel 是你程序里现成的、能问模型的东西
const llm = ({ system, prompt, signal }) => myModel.ask({ system, prompt, signal });

await decide('整呗', question, { llm, signal: AbortSignal.timeout(20_000) });
```

| 你的函数收到的 | |
|---|---|
| `system`、`prompt` | 写好的提示词，给普通模型用。 |
| `state`、`questions` | 同一道题，写成决策服务的格式：`{ state: { message }, questions: { answer: { type: 'choice', instructions, criteria } } }`。 |
| `signal` | 你传给 `decide` 的那个，时间到了就不用再问。 |

返回哪一种都行：模型说的那句话；`{ pick, probability }`；决策服务的整个回答。有决策服务的，两行就接上了：

```js
const llm = ({ state, questions, signal }) => gateway.decide({ state, questions }, { signal });
```

- 思考关掉，或者调到最低：这道题不用想，几秒就该有答案。
- 库不设时限、不重试、不缓存，要等多久由 `signal` 定。你的函数出了错，就是“不知道”。
- 内容超过 3000 字，模型只看到开头和结尾各 1500 字，中间略去多少会照实告诉它。

## 它只判断，不动手

选中以后做不做、要不要再确认一次，由你的程序定。退款、删除、发邮件这类收不回来的事，不要拿一句话的判断当授权：

- `by: 'words'` 是对着词表认的，同样的话永远是同样的答案；`by: 'llm'` 是模型的看法，可能会错，重要的事再问人一次。
- `probability` 是决策服务自己报的，门槛由你定。普通模型给不出靠得住的概率，所以没有这一项。
- 把内容、题目、结果记下来，认错的加进你的考题，换模型、改题目之前先考一次。

## 准不准

库里带着 396 句标好答案的真人说法，二十种语言都有，特意多放了词表认不得的。场景是一个团队在给人类干活，分四道题（`exam/`）：

| 问的是什么 | 句数 | 只用词表：认得 | 只用词表：认错 | 接上模型：答对 |
|---|---|---|---|---|
| 同不同意这份提案 | 170 | 48 | 0 | 164 |
| 是不是叫停 | 99 | 33 | 0 | 97 |
| 是不是叫接着做 | 74 | 28 | 0 | 70 |
| 同不同意创建仓库 | 53 | 16 | 0 | 53 |

模型是一个 95B 的开源模型，自己部署的，思考调到最低：一句一半在 5.2 秒以内，九成在 16.6 秒以内。答错的 12 句里，没有一句是把不相干的话当成同意。

不是我们写的考题：公开的英文数据 CLINC150 共 23,700 句，只用词表，150 句“是”认得 66 句，150 句“不”认得 51 句，没有一句认反；其余 23,400 句里，5 句道谢的话当成了同意，16 句“取消”“回头见”当成了不。

换了模型，或者改了题目，先考一次：

```sh
node exam/run.js                                             # 只考词表
node exam/run.js --llm=我的模型.js                            # 文件默认导出你那个问模型的函数
node exam/run.js --llm=我的模型.js --cases=我的考题.js         # 考自己的题，写法照着 exam 里的两个文件
```

## 做不到的

- 只看这一句话，不看上下文。要看的，写进 `instructions` 或者内容里。
- 照词认的只认短句，长的、绕着弯说的都是“不知道”。反话听不出来。
- `@yes` 里有“你定”“不错”这样的话。一定要人明确点头的，只用 `@confirm`。
- 一段超过 80 个字的不看；一句话超过 4000 个字，后面的不看，当成还说了别的。

## 加词，加语言

词都在 `lib/languages.js`，一种语言一段，每段十一类。加了语言，要在 `test/words.test.js` 里加一行样句，不然测试不过。业务里的说法不用加在这里，写进题目的 `words` 就行。

需要 Node 20 以上，浏览器里也能用。许可证 MIT。
