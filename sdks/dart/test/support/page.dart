// The page a browser test runs in, driven through the DOM: the client hears
// the same events a real page sends it.
import 'dart:js_interop';

import 'protocol_runner.dart';

@JS('Object.defineProperty')
external void _defineProperty(JSObject target, String name, JSAny descriptor);

@JS('document')
external _Target get _document;

@JS('window')
external _Target get _window;

extension type _Target._(JSObject _) implements JSObject {
  external bool dispatchEvent(_Event event);
}

@JS('Event')
extension type _Event._(JSObject _) implements JSObject {
  external factory _Event(String type);
}

/// Makes the page [state] (`visible` or `hidden`) and tells it so.
void showPage(String state) {
  _defineProperty(
    _document,
    'visibilityState',
    {'value': state, 'configurable': true}.jsify()!,
  );
  _document.dispatchEvent(_Event('visibilitychange'));
}

@JS('navigator')
external _Navigator get _navigator;

extension type _Navigator._(JSObject _) implements JSObject {
  external bool sendBeacon(String url, String data);
}

@JS('Reflect.deleteProperty')
external bool _deleteProperty(JSObject target, String name);

/// Runs [during] once, inside the page's next `sendBeacon`, when the browser
/// has the body and the caller has not been told yet. That is the state a
/// browser leaves behind when it stops a closing page's script there.
void duringNextBeacon(void Function() during) => _onNextBeacon((url, data) {
  final taken = _navigator.sendBeacon(url, data);
  during();
  return taken;
});

/// Refuses the page's next `sendBeacon`, as a browser whose quota is spent.
void refuseNextBeacon() => _onNextBeacon((url, data) => false);

void _onNextBeacon(bool Function(String url, String data) answer) {
  bool send(String url, String data) {
    // The browser's own function again, on the prototype.
    _deleteProperty(_navigator, 'sendBeacon');
    return answer(url, data);
  }

  _defineProperty(
    _navigator,
    'sendBeacon',
    {'value': send.toJS, 'configurable': true}.jsify()!,
  );
}

/// Tells the page it is being unloaded or put in the back-forward cache.
void firePageHide() => _window.dispatchEvent(_Event('pagehide'));

/// Tells the page the network came back.
void fireOnline() => _window.dispatchEvent(_Event('online'));

/// The test's own page, for the protocol runner.
final class DomPage implements Page {
  /// The page.
  const DomPage();

  @override
  void hide() => showPage('hidden');
  @override
  void show() => showPage('visible');
  @override
  void pageHide() => firePageHide();
  @override
  void online() => fireOnline();
}
