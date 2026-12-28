/** Files editor aids (git change view, line blame, JSON errors, import links) - merged into each locale's main dictionary. */
export const fileEditorAidsI18n = {
  en: {
    'filesView.editor.gitHunk.revert': 'Revert',
    'filesView.editor.gitHunk.close': 'Close',
    'filesView.editor.blame.uncommitted': 'Uncommitted changes',
    'filesView.editor.blame.openCommit': 'Open commit',
    'filesView.editor.blame.openCommitFailed': "Couldn't open this commit.",
    'filesView.editor.blame.messageFailed': "Couldn't load the rest of the message.",
    'filesView.editor.jsonSyntaxError': 'The JSON stops parsing here',
    'filesView.editor.importNotFound': 'No file found for {path}',
    'filesView.editor.importLookupFailed': 'Could not look up {path}',
    'inlineComment.toast.emptyEdit': 'Message not sent: the edited comment on {file} is empty. Add text to it or remove the comment.',
  },
  'zh-CN': {
    'filesView.editor.gitHunk.revert': '还原',
    'filesView.editor.gitHunk.close': '关闭',
    'filesView.editor.blame.uncommitted': '未提交的更改',
    'filesView.editor.blame.openCommit': '打开提交',
    'filesView.editor.blame.openCommitFailed': '无法打开此提交。',
    'filesView.editor.blame.messageFailed': '无法加载提交信息的其余部分。',
    'filesView.editor.jsonSyntaxError': 'JSON 从这里开始无法解析',
    'filesView.editor.importNotFound': '找不到 {path} 对应的文件',
    'filesView.editor.importLookupFailed': '无法查找 {path}',
    'inlineComment.toast.emptyEdit': '消息未发送：对 {file} 的评论修改后为空。请填写内容或移除该评论。',
  },
} as const;
