# Borshevik Android Indicator

GNOME Shell extension for Borshevik Linux — shows Android (Waydroid) in the top bar while it runs. When Android is running, its icon sits among the tray icons at the top right — also while Android is asleep, with no window open but still holding its memory. A spinner in the icon's head means Android is starting or stopping, or Borshevik is installing, updating, configuring or removing it. When Android is not running, there is no icon at all.

The icon's menu says what Android is doing, asleep included. It also has three commands:

- **Open Android** opens Android's full interface.
- **Android apps** opens Android's list of installed apps.
- **Stop Android** stops Android.

The indicator shows no errors. If Android fails to start, the icon simply goes away.

## Requirements

- GNOME Shell 50 or 51
- Android as Borshevik installs it: Waydroid, with Borshevik's control script and launch wrapper

## Goals

- Make a running Android visible. This matters most when it is asleep: it keeps its memory with no window open and no other sign that it is there. Let it be stopped from where it shows.
- Show that Android is starting. Borshevik starts it out of sight, so without the indicator, clicking an Android app shows nothing for the seconds Android takes to boot.
- Stay out of the way: no icon while Android is not running, no notifications and no error states.
