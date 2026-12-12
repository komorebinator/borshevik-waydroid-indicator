import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Util from 'resource:///org/gnome/shell/misc/util.js';
import { Extension, gettext as _ } from 'resource:///org/gnome/shell/extensions/extension.js';

const SESSION_NAME = 'id.waydro.Session'; // this user's Waydroid session, on the session bus
// Borshevik's control writes `<operation> <pid>` here while it changes Android, `done ...` after.
const BUSY_FILE = '/run/borshevik/waydroid-busy';
const OPERATIONS = ['install', 'upgrade', 'configure', 'remove'];
const CGROUPS = '/sys/fs/cgroup';
const CONTAINER_CGROUP = 'lxc.payload.waydroid'; // there while Waydroid's container runs
const BOOT_ASK_INTERVAL = 1; // seconds between asking a starting Android whether it has booted
const TRAY_POSITION = 1; // where AppIndicator puts tray icons in the right box
// Where the spinner goes, in the icon's own 16-unit square: in the notch cut out of the
// centre of the head.
const SPINNER = { size: 7.6, right: 4.2, bottom: 3.0 };

function readText(path) {
  try {
    const [, bytes] = GLib.file_get_contents(path);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

// Follows what Android is doing for this user and calls onChange with the state
// (hidden, running, sleeping or busy) and, while busy, why (an operation of
// Borshevik's control, starting or stopping). See spec: fields#state.
class AndroidWatcher {
  constructor(onChange) {
    this._onChange = onChange;
    this.session = false;
    this.operation = null;
    this.container = false;
    this.frozen = false;
    this.booted = false;
    this.stopping = false;
    this._settled = true; // false until an Android found running at start has said whether it booted
    this._eventsMonitor = null;
    this._ask = null;
    this._askTimeout = 0;
    this._last = null;
  }

  start() {
    this._cancellable = new Gio.Cancellable();
    this._busyMonitor = Gio.File.new_for_path(BUSY_FILE).monitor_file(Gio.FileMonitorFlags.NONE, null);
    this._busyMonitor.connect('changed', () => this._update());
    this._cgroupsMonitor = Gio.File.new_for_path(CGROUPS).monitor_directory(Gio.FileMonitorFlags.NONE, null);
    this._cgroupsMonitor.connect('changed', (_m, file, _other, event) => {
      if (file.get_basename() === CONTAINER_CGROUP
          && (event === Gio.FileMonitorEvent.CREATED || event === Gio.FileMonitorEvent.DELETED))
        this._update();
    });
    this._settled = !GLib.file_test(`${CGROUPS}/${CONTAINER_CGROUP}`, GLib.FileTest.EXISTS);
    // Calls back at once with the name's current owner, or its absence.
    this._nameWatch = Gio.bus_watch_name(Gio.BusType.SESSION, SESSION_NAME, Gio.BusNameWatcherFlags.NONE,
      () => { this.session = true; this._update(); },
      () => { this.session = false; this._update(); });
  }

  stop() {
    Gio.bus_unwatch_name(this._nameWatch);
    this._cancellable.cancel();
    if (this._askTimeout)
      GLib.source_remove(this._askTimeout);
    this._askTimeout = 0;
    for (const monitor of [this._busyMonitor, this._cgroupsMonitor, this._eventsMonitor])
      monitor?.cancel();
    this._eventsMonitor = null;
  }

  // The operation control is running, if its process is alive: one a crash left behind is not.
  _readOperation() {
    const match = (readText(BUSY_FILE) ?? '').trim().match(/^(\w+) (\d+)$/);
    return match && OPERATIONS.includes(match[1]) && GLib.file_test(`/proc/${match[2]}`, GLib.FileTest.EXISTS)
      ? match[1] : null;
  }

  _readContainer() {
    const dir = `${CGROUPS}/${CONTAINER_CGROUP}`;
    const events = readText(`${dir}/cgroup.events`);
    this.container = events !== null;
    this.frozen = this.container && /^frozen 1$/m.test(events);
    if (this.container && !this._eventsMonitor) {
      // The kernel announces a change of cgroup.events as a modification of the file.
      this._eventsMonitor = Gio.File.new_for_path(`${dir}/cgroup.events`).monitor_file(Gio.FileMonitorFlags.NONE, null);
      this._eventsMonitor.connect('changed', () => this._update());
    } else if (!this.container && this._eventsMonitor) {
      this._eventsMonitor.cancel();
      this._eventsMonitor = null;
    }
  }

  _update() {
    this.operation = this._readOperation();
    this._readContainer();
    if (!this.session)
      this.stopping = false;
    // A container gone, or a session ended, takes its boot with it: a container that
    // comes back under the same session is starting again.
    if (!this.session || !this.container)
      this.booted = false;
    // Android only sleeps once it has booted, and a frozen Android answers nothing.
    if (this.frozen) {
      this.booted = true;
      this._settled = true;
    }
    // Only this user's starting Android is waited on: anything else is known already.
    if (!this.session || !this.container)
      this._settled = true;
    this._askIfBooted();
    this._emit();
  }

  get state() {
    if (!this._settled)
      return { state: 'hidden', reason: null };
    if (this.operation)
      return { state: 'busy', reason: this.operation };
    if (!this.session)
      return { state: 'hidden', reason: null };
    if (this.stopping)
      return { state: 'busy', reason: 'stopping' };
    if (!this.container || !this.booted)
      return { state: 'busy', reason: 'starting' };
    return { state: this.frozen ? 'sleeping' : 'running', reason: null };
  }

  _emit() {
    const { state, reason } = this.state;
    const key = `${state} ${reason}`;
    if (key === this._last)
      return;
    this._last = key;
    this._onChange(state, reason);
  }

  // While Android starts: asks its boot property, once a second, until it answers 1.
  // See spec: decisions#boot-by-property.
  _askIfBooted() {
    const wanted = this.session && this.container && !this.frozen && !this.booted;
    if (!wanted || this._ask || this._askTimeout)
      return;
    const proc = Gio.Subprocess.new(['timeout', '5', 'waydroid', 'prop', 'get', 'sys.boot_completed'],
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    this._ask = proc;
    proc.communicate_utf8_async(null, this._cancellable, (_p, result) => {
      let out = '';
      try {
        [, out] = proc.communicate_utf8_finish(result);
      } catch (e) {
        if (e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
          return;
      }
      this._ask = null;
      if ((out ?? '').trim() === '1' && this.session && this.container)
        this.booted = true;
      this._settled = true;
      if (!this.booted)
        this._askTimeout = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, BOOT_ASK_INTERVAL, () => {
          this._askTimeout = 0;
          this._update();
          return GLib.SOURCE_REMOVE;
        });
      this._emit();
    });
  }

  // Stop Android was chosen: busy until the session has ended.
  markStopping() {
    this.stopping = true;
    this._emit();
  }
}

const STATE_TEXT = {
  running: () => _('Android is running'),
  sleeping: () => _('Android is asleep'),
  starting: () => _('Android is starting'),
  stopping: () => _('Android is stopping'),
  install: () => _('Android is being installed'),
  upgrade: () => _('Android is being updated'),
  configure: () => _('Android is being configured'),
  remove: () => _('Android is being removed'),
};

const AndroidIndicator = GObject.registerClass(
class AndroidIndicator extends PanelMenu.Button {
  constructor(extension, onStop) {
    super(0.0, _('Android'), false);
    this._iconsDir = `${extension.path}/icons`;

    // The icon, and the spinner inside its head.
    const box = new St.Widget({ layout_manager: new Clutter.BinLayout(), y_align: Clutter.ActorAlign.CENTER });
    this._icon = new St.Icon({ style_class: 'system-status-icon' });
    this._spinner = new St.Widget({
      x_expand: true,
      y_expand: true,
      x_align: Clutter.ActorAlign.END,
      y_align: Clutter.ActorAlign.END,
    });
    box.add_child(this._icon);
    box.add_child(this._spinner);
    this.add_child(box);
    this._icon.connect('style-changed', () => this._placeSpinner());

    this._status = new PopupMenu.PopupMenuItem('', { reactive: false, can_focus: false });
    this.menu.addMenuItem(this._status);
    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    // The commands of Borshevik's own Android entries, run as the user.
    this._actions = [
      this.menu.addAction(_('Open Android'), () => Util.spawn(['waydroid', 'show-full-ui'])),
      this.menu.addAction(_('Android apps'),
        () => Util.spawn(['waydroid', 'app', 'intent', 'android.settings.MANAGE_APPLICATIONS_SETTINGS', ''])),
      this.menu.addAction(_('Stop Android'), () => {
        onStop();
        Util.spawn(['waydroid', 'session', 'stop']);
      }),
    ];
  }

  // The spinner is sized and placed in the icon's own units, so it follows the
  // icon's size, which the theme gives in em, and its padding and margin.
  _placeSpinner() {
    const node = this._icon.get_theme_node();
    const k = node.get_length('icon-size') / 16;
    const size = Math.round(SPINNER.size * k);
    this._spinner.set_size(size, size);
    // Moved by translation, not margins: St sets a widget's margins from its style.
    const edge = side => node.get_margin(side) + node.get_padding(side);
    this._spinner.translation_x = -Math.round(edge(St.Side.RIGHT) + SPINNER.right * k);
    this._spinner.translation_y = -Math.round(edge(St.Side.BOTTOM) + SPINNER.bottom * k);
  }

  setState(state, reason) {
    this.container.visible = state !== 'hidden';
    if (state === 'hidden') {
      this.menu.close();
      this._spinner.set_content(null);
      return;
    }
    // Asleep looks the same as running: only the menu tells them apart.
    const icon = state === 'busy' ? '-badge' : '';
    this._icon.gicon = Gio.icon_new_for_string(`${this._iconsDir}/borshevik-waydroid${icon}-symbolic.svg`);
    if (state === 'busy' && !this._spinner.content)
      this._spinner.set_content(new St.SpinnerContent());
    else if (state !== 'busy')
      this._spinner.set_content(null);
    this._status.label.text = STATE_TEXT[reason ?? state]();
    const operating = OPERATIONS.includes(reason);
    for (const item of this._actions)
      item.setSensitive(!operating && reason !== 'stopping');
  }
});

export default class WaydroidIndicatorExtension extends Extension {
  enable() {
    this._indicator = new AndroidIndicator(this, () => this._watcher.markStopping());
    this._indicator.container.visible = false;
    Main.panel.addToStatusArea(this.uuid, this._indicator, TRAY_POSITION, 'right');
    this._watcher = new AndroidWatcher((state, reason) => this._indicator.setState(state, reason));
    this._watcher.start();
  }

  disable() {
    this._watcher.stop();
    this._watcher = null;
    this._indicator.destroy();
    this._indicator = null;
  }
}
