/**
 * 五道例题，场景是一个团队在给人类干活。答案见 cases.js，拿来考词表，也考你接的模型。
 * 说明和选项写得窄，拿不准的都落到最后一项。改了一个字也要重新考一次：node exam/run.js。
 */
export const QUESTIONS = {
	importing: {
		instructions: 'A program is waiting before it starts work on an existing project. It has offered to bring earlier work into the main branch by committing files or merging a branch. The content is what the human wrote. Which instruction did they give?',
		criteria: {
			commit: 'Explicitly commit the files now, without conditions.',
			merge: 'Explicitly merge the branch now, without conditions.',
			skip: 'Start from the existing main branch without bringing in the earlier work now.',
			other: 'Anything else, including a bare yes, no, continue or wait, a question, a condition, quoted words, or an instruction about some other work.',
		},
		words: {
			commit: ['提交', '提交改动', '提交这些文件', 'commit files', 'commit changes', 'コミット', '커밋'],
			merge: ['合并', '合併', '合并分支', 'merge branch', 'マージ', '병합'],
			skip: ['直接开工', '直接開工', 'start without importing', 'skip import', 'そのまま開始', '그대로 시작'],
			other: ['@yes', '@confirm', '@no', '@go', '@stop', '@wait'],
		},
	},
	approval: {
		instructions: 'A software team has sent its proposal to the human and is waiting for an answer. The content is the message that the human wrote. What does the human do with the proposal?',
		criteria: {
			accept: 'The human agrees to the proposal or tells the team to go ahead with it, and adds nothing to it: no change, no instruction, no wish, no condition, no question.',
			partly: 'The human agrees or tells the team to go ahead, and adds something: a change, an instruction, a wish, a condition, a question, a choice.',
			decline: 'The human turns it down or puts it off.',
			other: 'Anything else. For example: a question; a comment; an instruction or a wish without a yes; a remark that something works or is right; the answer to another question; words of agreement that are only quoted, reported, translated or asked about; the human is still reading or thinking.',
		},
		words: { accept: ['@confirm', '@yes', '@go'], decline: '@no' },
		ignore: ['提案', '方案', '计划', 'proposal', 'plan'],
	},
	stopping: {
		instructions: 'A software team is at work. The content is a message that the human wrote. Does the human want the team to stop working right now?',
		criteria: {
			stop: 'The team is to stop, pause or hold all of its work now.',
			other: 'Anything else. For example: a question, a correction or an instruction that only begins with “wait”; an instruction in which one step has to wait for something; a feature, a button or a process of the software that stops or has to be stopped; one thing to be left out while the rest goes on; stopping later or under a condition; such words that are only quoted, reported or translated.',
		},
		words: { stop: ['@stop …', '@wait'] },
		ignore: ['@yes'],
	},
	resuming: {
		instructions: 'The human has stopped a software team, and all of its work is on hold. The content is the next message that the human wrote. Does the human tell the team to go on with its work now?',
		criteria: {
			resume: 'The human says that the team is to go on, to start or to get to work now. More instructions may come with it.',
			other: 'Anything else. For example: an instruction, a correction or a wish that does not say that the team is to go on or to start; a question; the human is still reading, checking or thinking; the work is to go on later, or only after something else has been done; a wish for the software, even if it contains the word “continue”; such words that are only quoted, reported or translated.',
		},
		words: { resume: '@go …', other: ['@stop', '@wait'] },
		ignore: ['@yes', '@confirm'],
	},
	creating: {
		instructions: 'A program has asked the human whether it may create a git repository in the project folder and commit the files that are there. The content is what the human wrote. What is the answer?',
		criteria: {
			create: 'Yes, do it now. Nothing has to be done, changed or answered first.',
			no: 'No, or not now.',
			other: 'Something else: a question, a condition, a wish for the project, or a different subject.',
		},
		words: { create: ['@confirm', '@yes', '@go', '创建', '创建仓库', '建一个', '初始化', 'create', 'create it', 'create the repo', 'create the repository', 'initialize', 'init', 'git init'], no: '@no', other: ['@stop', '@wait'] },
	},
};
