/**
 * Verse View Server — Application Configuration
 *
 * Edit these values directly without modifying server.js.
 * Exposed to clients via GET /api/appconfig (reloaded automatically when modified).
 *
 * externalTabs item options:
 *   - id: Stable unique identifier (preserves client toggle/URL preferences if you rename the tab)
 *   - name: Tab label displayed in the Presenter console
 *   - url: External website URL (supports {host} placeholder, e.g. 'http://{host}:3001')
 *   - enabledByDefault: true = visible by default, false = hidden until toggled on in Settings
 */

export default {
  externalTabs: [
    {
      id: 'display',
      name: 'Display',
      url: '/display/',
      enabledByDefault: true
    },
    {
      id: 'example',
      name: 'Example',
      url: 'https://example.com',
      enabledByDefault: false
    }
  ]
};
