'use strict';

// Family names; an explicit agent ID selects its own catalog instead.
module.exports = {
  plan: { claude: 'fable', codex: 'astra' },
  implementation: { claude: 'opus', codex: 'astra' },
  review: { claude: 'fable', codex: 'astra' },
  description: { claude: 'haiku', codex: null },
};
