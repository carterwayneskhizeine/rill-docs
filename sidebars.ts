import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

const sidebars: SidebarsConfig = {
  handbook: [
    'index',
    'getting-started',
    {type: 'category', label: 'Agentic AI Systems', items: ['learn/agent-harness']},
    {type: 'category', label: '系统架构', items: ['architecture/overview']},
    {type: 'category', label: '源码导读', items: [
      'walkthrough/model-request',
      'walkthrough/tool-loop',
      'walkthrough/workspace-tools',
      'walkthrough/saved-sessions',
      'walkthrough/context-compaction',
      'walkthrough/interactive-chat',
      'walkthrough/suggestions',
      'walkthrough/project-instructions-and-skills',
      'walkthrough/mcp-tools',
      'walkthrough/saved-tasks',
      'walkthrough/background-tasks',
      'walkthrough/midi-rill',
    ]},
    {type: 'category', label: '工程实践', items: ['engineering/testing', 'engineering/harness-acceptance']},
    {type: 'category', label: '参考项目', items: ['references/index', 'references/pi-ecosystem', 'references/earendil-works', 'references/pi-roam', 'references/minimax-code']},
    {type: 'category', label: '开发日志', items: [
      'journal/phase-1-step-1',
      'journal/phase-1-step-2',
      'journal/phase-1-step-3',
      'journal/phase-1-step-4',
      'journal/phase-1-step-5',
      'journal/phase-1-step-6',
      'journal/phase-2-step-1',
      'journal/phase-2-step-2',
      'journal/phase-2-step-3',
      'journal/phase-2-step-4',
      'journal/phase-2-step-5',
      'journal/phase-2-terminal-and-identity',
      'journal/phase-3-step-1',
      'journal/phase-3-step-2',
      'journal/phase-3-step-3',
      'journal/roam-adoption',
    ]},
    {type: 'category', label: 'API 参考', items: [
      'api/model-adapter',
      'api/agent-tools',
    ]},
  ],
};
export default sidebars;
