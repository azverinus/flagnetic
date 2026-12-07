// A browser may stop a closing page's script wherever it is: Firefox ends
// the `pagehide` handler midway, without running a `catch` or a `finally`,
// and then delivers `visibilitychange`. Dart cannot stop a call and carry on,
// so the transport here throws: nothing in the queue's own code catches it,
// which leaves the queue as the browser would. `web_test.dart` hides a real
// page a second time while its beacon is being taken.
import 'dart:async';
import 'dart:convert';

import 'package:flagnetic/flagnetic.dart';
import 'package:flagnetic/src/client/deprecation.dart';
import 'package:flagnetic/src/client/events.dart';
import 'package:flagnetic/src/client/ingest.dart';
import 'package:flagnetic/src/client/transport/transport.dart';
import 'package:test/test.dart';

import 'support/scripted.dart';

/// What the browser does with one beacon.
enum _Beacon {
  /// Takes it.
  takes,

  /// Answers that its quota is spent.
  refuses,

  /// Stops the page's script before the call.
  stopsBefore,

  /// Takes it and stops the page's script as the call returns.
  stopsAfter,
}

final class _Stopped implements Exception {}

/// A browser that does what [script] says with each beacon, then takes every
/// further one, and accepts every request.
final class _Browser implements Transport {
  _Browser(this.script);

  final List<_Beacon> script;
  final List<Map<String, Object?>> sent = [];

  void _take(String body) => sent.addAll(
    ((jsonDecode(body) as Map)['events'] as List).cast<Map<String, Object?>>(),
  );

  @override
  bool beacon(Uri url, String body, Handover handover) {
    final does = script.isEmpty ? _Beacon.takes : script.removeAt(0);
    if (does == _Beacon.stopsBefore) throw _Stopped();
    if (does == _Beacon.refuses) return false;
    handover.given = true;
    _take(body);
    if (does == _Beacon.stopsAfter) throw _Stopped();
    return true;
  }

  @override
  Future<TransportResponse> postJson(
    Uri url,
    Map<String, String> headers,
    List<int> json,
    Duration timeout, {
    int maxBytes = maxResponseBytes,
  }) async {
    _take(utf8.decode(json));
    return (status: 202, headers: <String, String>{}, body: utf8.encode('{}'));
  }

  @override
  Future<TransportStream> openStream(
    Uri url,
    Map<String, String> headers,
    Duration timeout,
  ) => throw UnimplementedError();

  @override
  void close() {}
}

typedef _Page = ({
  Ingest queue,
  _Browser browser,
  SummaryCounter summary,
  InMemoryStore store,
});

_Page _page(
  List<_Beacon> script, {
  int eventBatchSize = 100,
  int? Function()? rulesetVersion,
}) {
  final browser = _Browser([...script]);
  final summary = SummaryCounter();
  final store = InMemoryStore();
  void log(LogLevel level, String event, Map<String, Object?> fields) {}
  final queue = Ingest(
    url: Uri.parse('https://flags.example.com/sdk/v1/events'),
    deprecations: DeprecationLog(log),
    sdkKey: clientKey,
    settings: (
      platform: 'web',
      appVersion: () => null,
      requestTimeout: const Duration(seconds: 1),
      flushInterval: const Duration(hours: 1),
      summaryInterval: const Duration(hours: 1),
      eventBatchSize: eventBatchSize,
      eventQueueCapacity: 1000,
      retryBackoff: const Duration(milliseconds: 1),
      retryBackoffCap: const Duration(milliseconds: 1),
      unauthorizedBackoffCap: const Duration(milliseconds: 1),
      sendSummaries: true,
    ),
    transport: browser,
    summary: summary,
    rulesetVersion: rulesetVersion ?? () => 1,
    keyRefused: (status, {code}) {},
    log: log,
    store: store,
    keys: clientKeys,
  );
  addTearDown(queue.close);
  return (queue: queue, browser: browser, summary: summary, store: store);
}

void _alias(_Page page, String unitId) => page.queue.record(
  aliasEvent(DateTime.now().toUtc(), (
    fromUnitType: 'anonymous',
    fromUnitId: unitId,
    toUnitType: 'user',
    toUnitId: 'u-1001',
  )),
);

void _hide(_Page page) => page.queue.setForeground(foreground: false);

void _stoppedHide(_Page page) =>
    expect(() => _hide(page), throwsA(isA<_Stopped>()));

List<Object?> _units(_Page page) => [
  for (final event in page.browser.sent) event['from_unit_id'],
];

void main() {
  // What may still run after the stopped `pagehide` listener: the client's
  // own `visibilitychange` listener, or a listener of the app that flushes.
  final next = <String, Future<void> Function(_Page)>{
    'hide': (page) async => _hide(page),
    'flush': (page) => page.queue.flush(),
  };
  for (final MapEntry(key: name, value: then) in next.entries) {
    for (final (point, stop) in [
      ('before', _Beacon.stopsBefore),
      ('after', _Beacon.stopsAfter),
    ]) {
      test(
        'a hide stopped $point its beacon leaves the next $name to send each '
        'event once',
        () async {
          final page = _page([stop]);
          _alias(page, 'd-1');
          _stoppedHide(page);
          await then(page);
          await page.queue.writes;
          expect(_units(page), ['d-1']);
          expect(
            page.store.entries,
            isEmpty,
            reason: 'nothing is left for the next load to send again',
          );
        },
      );
    }
  }

  test('a hide stopped after its second batch sends each event once', () {
    final page = _page([_Beacon.takes, _Beacon.stopsAfter], eventBatchSize: 2);
    // A full batch is posted on a later turn of the event loop, so the hide
    // below finds all five queued.
    for (var i = 1; i <= 5; i++) {
      _alias(page, 'd-$i');
    }
    _stoppedHide(page);
    _hide(page);
    expect(_units(page), ['d-1', 'd-2', 'd-3', 'd-4', 'd-5']);
  });

  test('an event recorded after a stopped hide goes with the next one', () {
    final page = _page([_Beacon.stopsAfter]);
    _alias(page, 'd-1');
    _stoppedHide(page);
    _alias(page, 'd-2');
    _hide(page);
    expect(_units(page), ['d-1', 'd-2']);
  });

  test('a summary a stopped hide sent is not merged into the next', () {
    final page = _page([_Beacon.stopsAfter]);
    page.summary.count('checkout', 'on', 'targeting_match');
    _stoppedHide(page);
    page.summary.count('checkout', 'on', 'targeting_match');
    _hide(page);
    expect(
      [for (final event in page.browser.sent) rowsOf(event).single.count],
      [1, 1],
    );
  });

  test('a hide stopped while it merges a queued summary keeps it', () {
    var stop = false;
    final page = _page(
      [_Beacon.refuses],
      // Read while the merged summary is being built.
      rulesetVersion: () => stop ? throw _Stopped() : 1,
    );
    page.summary.count('checkout', 'on', 'targeting_match');
    _hide(page);
    expect(page.browser.sent, isEmpty);
    page.summary.count('search', 'on', 'targeting_match');
    stop = true;
    _stoppedHide(page);
    stop = false;
    _hide(page);
    expect([
      for (final event in page.browser.sent)
        for (final row in rowsOf(event)) row.flag,
    ], contains('checkout'));
  });

  test(
    'a batch the browser refuses stays queued and goes by a request',
    () async {
      final page = _page([_Beacon.refuses]);
      _alias(page, 'd-1');
      _hide(page);
      expect(_units(page), isEmpty);
      await page.queue.flush();
      expect(_units(page), ['d-1']);
    },
  );
}
