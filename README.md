# Borshevik Android Indicator

GNOME Shell extension for Borshevik Linux — shows Android (Waydroid) in the top bar while it runs. When Android is running, its icon sits among the tray icons at the top right. A spinner in the icon's head means Android is starting or stopping, or Borshevik is installing, updating, configuring or removing it. While Android is asleep, a crescent moon takes the spinner's place: Android wakes by itself when you open an Android app, and holds its memory meanwhile. When Android is not running, there is no icon at all.

The icon's menu says what Android is doing. It also has four commands:

- **Show desktop** opens Android's desktop, its full interface.
- **Installed applications** opens Android's list of installed apps.
- **Settings** opens Android's settings.
- **Stop Android** stops Android.

The indicator shows no errors. If Android fails to start, the icon simply goes away.

## Requirements

- GNOME Shell 50 or 51
- Android as Borshevik installs it: Waydroid, with Borshevik's control script and launch wrapper

## Goals

- Make a running Android visible, asleep or awake, and let it be stopped from where it shows: a sleeping Android, which wakes by itself when an app is opened, still holds its memory.
- Show that Android is starting. Borshevik starts it out of sight, so without the indicator, clicking an Android app shows nothing for the seconds Android takes to boot.
- Stay out of the way: no icon while Android is not running, no notifications and no error states.
