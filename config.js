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
 *
 * obs options (server-side only — never exposed over HTTP /api/appconfig):
 *   - enabled: Set to true to enable server-side OBS WebSocket v5 connection
 *   - ip: OBS WebSocket host/IP (usually '127.0.0.1' when OBS is on the same PC)
 *   - port: OBS WebSocket port (default: 4455)
 *   - password: OBS WebSocket server password (leave '' if authentication is disabled)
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
  ],

  // Server-only OBS WebSocket v5 connection (never exposed to browser clients)
  obs: {
    enabled: false,
    ip: '127.0.0.1',
    port: 4455,
    password: ''
  }
};
