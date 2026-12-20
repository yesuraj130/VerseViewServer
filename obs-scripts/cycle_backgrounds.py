"""
OBS Studio Python Script — Cycle Backgrounds on Verse View Webhook

Listens for HTTP GET/POST/PUT requests (default: http://127.0.0.1:8765/cycle)
and sequentially cycles through background sources inside a chosen OBS scene
or group (shows the next source, hides the others).

Setup in OBS:
1. Tools -> Scripts -> Python Settings: set your Python 3 installation path.
2. Tools -> Scripts -> "+" -> select this file (obs-scripts/cycle_backgrounds.py).
3. Choose the Scene Name (and optional Group Name or Source Names).
4. In Verse View Settings -> Actions -> Add Action -> HTTP - Webhook:
   - On Slide Changed URL: http://127.0.0.1:8765/cycle
"""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse
import json
import threading
import obspython as obs

# ---------------------------------------------------------------------------
# Script state
# ---------------------------------------------------------------------------
config = {
    "host": "127.0.0.1",
    "port": 8765,
    "path": "/cycle",
    "scene_name": "",
    "group_name": "",
    "source_names": "",
}

_server = None
_server_thread = None
_server_key = None
_pending_cycles = 0
_pending_lock = threading.Lock()
_last_index = -1
_timer_active = False


# ---------------------------------------------------------------------------
# HTTP Webhook Server (runs on background daemon thread)
# ---------------------------------------------------------------------------
def _normalize_path(raw_path):
    path = (raw_path or "/cycle").strip()
    if not path.startswith("/"):
        path = "/" + path
    return path


class _WebhookHandler(BaseHTTPRequestHandler):
    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle_cycle(self):
        parsed = urlparse(self.path)
        expected_path = _normalize_path(config["path"])
        if parsed.path != expected_path:
            self._send_json(404, {"success": False, "error": "Not found"})
            return

        # Consume optional request body cleanly
        content_length = int(self.headers.get("Content-Length", "0") or "0")
        if content_length > 0:
            try:
                self.rfile.read(min(content_length, 65536))
            except Exception:
                pass

        with _pending_lock:
            global _pending_cycles
            _pending_cycles += 1

        self._send_json(200, {"success": True, "queued": True})

    def do_GET(self):
        self._handle_cycle()

    def do_POST(self):
        self._handle_cycle()

    def do_PUT(self):
        self._handle_cycle()

    def log_message(self, format, *args):
        # Suppress noisy per-request stderr logs inside OBS
        return


def _stop_server():
    global _server, _server_thread, _server_key
    srv = _server
    _server = None
    _server_thread = None
    _server_key = None
    if srv is not None:
        try:
            srv.shutdown()
        except Exception:
            pass
        try:
            srv.server_close()
        except Exception:
            pass


def _start_server_if_needed():
    global _server, _server_thread, _server_key
    host = (config["host"] or "127.0.0.1").strip()
    port = int(config["port"] or 8765)
    path = _normalize_path(config["path"])
    key = (host, port, path)

    if _server is not None and _server_key == key:
        return

    _stop_server()

    try:
        srv = ThreadingHTTPServer((host, port), _WebhookHandler)
        srv.daemon_threads = True
        thread = threading.Thread(target=srv.serve_forever, daemon=True)
        thread.start()
        _server = srv
        _server_thread = thread
        _server_key = key
        obs.script_log(
            obs.LOG_INFO,
            f"[CycleBackgrounds] Listening on http://{host}:{port}{path}",
        )
    except Exception as exc:
        obs.script_log(
            obs.LOG_ERROR,
            f"[CycleBackgrounds] Could not start HTTP listener on {host}:{port}: {exc}",
        )


# ---------------------------------------------------------------------------
# Background cycling logic (MUST run on OBS main thread)
# ---------------------------------------------------------------------------
def _parse_source_filter(raw):
    if not raw:
        return []
    return [part.strip() for part in raw.split(",") if part.strip()]


def _get_target_scene():
    scene_name = (config["scene_name"] or "").strip()
    if not scene_name:
        return None, None

    scene_source = obs.obs_get_source_by_name(scene_name)
    if scene_source is None:
        obs.script_log(
            obs.LOG_WARNING, f'[CycleBackgrounds] Scene not found: "{scene_name}"'
        )
        return None, None

    scene = obs.obs_scene_from_source(scene_source)
    if scene is None:
        obs.obs_source_release(scene_source)
        return None, None

    group_name = (config["group_name"] or "").strip()
    if not group_name:
        return scene, scene_source

    group_item = obs.obs_scene_find_source(scene, group_name)
    if group_item is None:
        obs.script_log(
            obs.LOG_WARNING,
            f'[CycleBackgrounds] Group "{group_name}" not found in scene "{scene_name}"',
        )
        obs.obs_source_release(scene_source)
        return None, None

    group_source = obs.obs_sceneitem_get_source(group_item)
    group_scene = obs.obs_group_from_source(group_source)
    if group_scene is None:
        obs.script_log(
            obs.LOG_WARNING,
            f'[CycleBackgrounds] Source "{group_name}" is not a group',
        )
        obs.obs_source_release(scene_source)
        return None, None

    # Keep scene_source alive until caller releases it
    return group_scene, scene_source


def cycle_next_background():
    global _last_index

    target_scene, release_source = _get_target_scene()
    if target_scene is None:
        return

    items = None
    try:
        items = obs.obs_scene_enum_items(target_scene)
        if not items:
            obs.script_log(obs.LOG_WARNING, "[CycleBackgrounds] No sources found to cycle.")
            return

        # Build ordered list of (name, scene_item)
        named_items = []
        for item in items:
            src = obs.obs_sceneitem_get_source(item)
            name = obs.obs_source_get_name(src) if src is not None else ""
            if name:
                named_items.append((name, item))

        explicit_names = _parse_source_filter(config["source_names"])
        if explicit_names:
            item_map = {name: item for name, item in named_items}
            candidates = [(name, item_map[name]) for name in explicit_names if name in item_map]
            if not candidates:
                obs.script_log(
                    obs.LOG_WARNING,
                    "[CycleBackgrounds] None of the configured Source Names were found.",
                )
                return
        else:
            candidates = named_items

        if not candidates:
            return

        # Find currently visible background so sequential cycling stays synced
        current_idx = -1
        for idx, (_, item) in enumerate(candidates):
            if obs.obs_sceneitem_visible(item):
                current_idx = idx
                break

        if current_idx == -1:
            current_idx = _last_index

        next_idx = (current_idx + 1) % len(candidates)
        _last_index = next_idx

        for idx, (_, item) in enumerate(candidates):
            obs.obs_sceneitem_set_visible(item, idx == next_idx)

        obs.script_log(
            obs.LOG_INFO,
            f'[CycleBackgrounds] Switched to "{candidates[next_idx][0]}" ({next_idx + 1}/{len(candidates)})',
        )
    finally:
        if items is not None:
            obs.sceneitem_list_release(items)
        if release_source is not None:
            obs.obs_source_release(release_source)


def _process_pending_cycles():
    global _pending_cycles
    with _pending_lock:
        if _pending_cycles <= 0:
            return
        _pending_cycles = 0

    cycle_next_background()


def _on_test_cycle_clicked(props, prop):
    cycle_next_background()
    return False


# ---------------------------------------------------------------------------
# OBS Script Lifecycle Callbacks
# ---------------------------------------------------------------------------
def script_description():
    return (
        "<b>Cycle Backgrounds on Verse View Webhook</b><br><br>"
        "Listens for HTTP GET/POST/PUT webhooks (default: "
        "<code>http://127.0.0.1:8765/cycle</code>) and sequentially shows the "
        "next background source while hiding the others.<br><br>"
        "Tip: Put your background sources inside an OBS <b>Group</b> and enter "
        "the Group Name, OR list exact Source Names (comma-separated)."
    )


def script_defaults(settings):
    obs.obs_data_set_default_string(settings, "host", "127.0.0.1")
    obs.obs_data_set_default_int(settings, "port", 8765)
    obs.obs_data_set_default_string(settings, "path", "/cycle")
    obs.obs_data_set_default_string(settings, "scene_name", "")
    obs.obs_data_set_default_string(settings, "group_name", "")
    obs.obs_data_set_default_string(settings, "source_names", "")


def script_properties():
    props = obs.obs_properties_create()

    scene_prop = obs.obs_properties_add_list(
        props,
        "scene_name",
        "OBS Scene Name",
        obs.OBS_COMBO_TYPE_EDITABLE,
        obs.OBS_COMBO_FORMAT_STRING,
    )
    scenes = obs.obs_frontend_get_scenes()
    if scenes is not None:
        try:
            for scene_src in scenes:
                name = obs.obs_source_get_name(scene_src)
                if name:
                    obs.obs_property_list_add_string(scene_prop, name, name)
        finally:
            obs.source_list_release(scenes)

    obs.obs_properties_add_text(
        props,
        "group_name",
        "Group Name (optional)",
        obs.OBS_TEXT_DEFAULT,
    )
    obs.obs_properties_add_text(
        props,
        "source_names",
        "Source Names (optional, comma-separated)",
        obs.OBS_TEXT_DEFAULT,
    )
    obs.obs_properties_add_text(
        props,
        "host",
        "Listen Host",
        obs.OBS_TEXT_DEFAULT,
    )
    obs.obs_properties_add_int(
        props,
        "port",
        "Listen Port",
        1024,
        65535,
        1,
    )
    obs.obs_properties_add_text(
        props,
        "path",
        "Webhook Path",
        obs.OBS_TEXT_DEFAULT,
    )
    obs.obs_properties_add_button(
        props,
        "test_cycle",
        "Cycle Next Background Now",
        _on_test_cycle_clicked,
    )
    return props


def script_update(settings):
    config["host"] = obs.obs_data_get_string(settings, "host") or "127.0.0.1"
    config["port"] = obs.obs_data_get_int(settings, "port") or 8765
    config["path"] = obs.obs_data_get_string(settings, "path") or "/cycle"
    config["scene_name"] = obs.obs_data_get_string(settings, "scene_name") or ""
    config["group_name"] = obs.obs_data_get_string(settings, "group_name") or ""
    config["source_names"] = obs.obs_data_get_string(settings, "source_names") or ""

    _start_server_if_needed()


def script_load(settings):
    global _timer_active
    script_update(settings)
    if not _timer_active:
        obs.timer_add(_process_pending_cycles, 50)
        _timer_active = True


def script_unload():
    global _timer_active
    if _timer_active:
        obs.timer_remove(_process_pending_cycles)
        _timer_active = False
    _stop_server()
