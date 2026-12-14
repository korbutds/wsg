'use strict';

// Family names; an explicit agent ID selects its own catalog instead.
module.exports = {
  spec: { claude: 'fable', codex: 'astra' },
  plan: { claude: 'fable', codex: 'astra' },
  implementation: { claude: 'opus', codex: 'astra' },
  review: { claude: 'fable', codex: 'astra' },
  description: { claude: 'haiku', codex: null },
};
