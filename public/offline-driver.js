/*
 * Transport — offline driver recorder (dependency-free).
 *
 * Loaded by /offline-driver.html (served for /driver navigations when the
 * service worker has no network) and by mobile-www/offline.html (Capacitor
 * server.errorPath when the native WebView cannot reach production).
 *
 * It records GPS fixes into the same queue the live DriverApp replays:
 *  - Same origin (PWA): localStorage key transport-position-queue-v1:<uid>,
 *    the exact key DriverApp uses.
 *  - Native fallback (https://localhost): Capacitor Preferences, because
 *    localStorage is origin-scoped and cannot bridge to the remote app.
 *    DriverApp merges that Preferences queue on its next load.
 *
 * When connectivity returns the page flushes the queue (same origin) or
 * hands control back to the live app with ?resume=1, which restarts the
 * shift and background watcher.
 */
(function () {
  "use strict";

  var DEFAULT_ORIGIN = "https://transport-bibash-poudel-s-projects.vercel.app";
  var LS_CONFIG = "transport-driver-offline-config-v1";
  var LS_QUEUE_PREFIX = "transport-position-queue-v1:";
  var LS_RECORDING = "transport-driver-recording-v1";
  var PREF_CONFIG = "transport_driver_config_v1";
  var PREF_QUEUE_PREFIX = "transport_driver_queue_v1:";
  var PREF_RECORDING = "transport_driver_recording_v1";

  var SEND_EVERY_MS = 10000;
  var MIN_MOVE_M = 8;
  var KEEPALIVE_MS = 60000;
  var QUEUE_MAX = 300;
  var QUEUE_MAX_AGE_MS = 15 * 60000;
  var FLUSH_RETRY_MS = 15000;

  var cap = null;
  var NATIVE = false;
  try {
    cap = window.Capacitor || null;
    NATIVE = !!(cap && typeof cap.isNativePlatform === "function" && cap.isNativePlatform());
  } catch (e) {
    NATIVE = false;
  }

  // Standalone page: Capacitor plugin JS wrappers may not have been loaded,
  // so register the proxy ourselves (Capacitor.Plugins is only populated
  // once a wrapper module calls registerPlugin).
  var pluginCache = {};
  function nativePlugin(name) {
    if (!cap) return null;
    if (pluginCache[name]) return pluginCache[name];
    try {
      if (cap.Plugins && cap.Plugins[name]) {
        pluginCache[name] = cap.Plugins[name];
      } else if (typeof cap.registerPlugin === "function") {
        pluginCache[name] = cap.registerPlugin(name);
      }
    } catch (e) {
      return null;
    }
    return pluginCache[name] || null;
  }

  function prefs() {
    return nativePlugin("Preferences");
  }
  function usePrefs() {
    return NATIVE && !!prefs();
  }

  function prefGet(key) {
    var p = prefs();
    if (!p) return Promise.resolve(null);
    return Promise.resolve(p.get({ key: key }))
      .then(function (r) {
        return r && r.value != null ? r.value : null;
      })
      .catch(function () {
        return null;
      });
  }
  function prefSet(key, value) {
    var p = prefs();
    if (!p) return Promise.resolve();
    return Promise.resolve(p.set({ key: key, value: value })).catch(function () {});
  }

  function storageKey(kind, uid) {
    if (kind === "config") return usePrefs() ? PREF_CONFIG : LS_CONFIG;
    if (kind === "recording") return usePrefs() ? PREF_RECORDING : LS_RECORDING;
    return (usePrefs() ? PREF_QUEUE_PREFIX : LS_QUEUE_PREFIX) + uid;
  }

  function getItem(kind, uid) {
    var key = storageKey(kind, uid);
    if (usePrefs()) return prefGet(key);
    return Promise.resolve()
      .then(function () {
        return localStorage.getItem(key);
      })
      .catch(function () {
        return null;
      });
  }

  function setItem(kind, uid, value) {
    var key = storageKey(kind, uid);
    if (usePrefs()) return prefSet(key, value);
    return Promise.resolve()
      .then(function () {
        localStorage.setItem(key, value);
      })
      .catch(function () {});
  }

  var $ = function (id) {
    return document.getElementById(id);
  };
  var el = {
    setup: $("setup"),
    recorder: $("recorder"),
    name: $("driver-name"),
    vehicle: $("vehicle"),
    pill: $("pill"),
    statusText: $("status-text"),
    toggle: $("toggle"),
    recorded: $("recorded"),
    queued: $("queued"),
    accuracy: $("accuracy"),
    hint: $("hint"),
    retry: $("retry-btn"),
  };

  var config = null;
  var queue = [];
  var recording = false;
  var startedAt = null;
  var recorded = 0;
  var accuracy = null;
  var seq = 0;
  var lastQueuedAt = 0;
  var lastPos = null;
  var watchId = null;
  var nativeWatchId = null;
  var watchFallback = false;
  var flushing = false;
  var retryAfterUntil = 0;
  var redirecting = false;
  var writes = Promise.resolve();
  var lastError = null;

  function parseQueue(raw) {
    try {
      var arr = JSON.parse(raw || "[]");
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (p) {
        return p && typeof p.body === "string" && typeof p.ts === "number";
      });
    } catch (e) {
      return [];
    }
  }

  function parseConfig(raw) {
    try {
      var c = JSON.parse(raw || "null");
      if (!c || typeof c.uid !== "string" || !c.uid) return null;
      return c;
    } catch (e) {
      return null;
    }
  }

  function parseRecording(raw) {
    try {
      var r = JSON.parse(raw || "null");
      return r && typeof r === "object" ? r : null;
    } catch (e) {
      return null;
    }
  }

  function saveQueue() {
    if (queue.length > QUEUE_MAX) queue = queue.slice(queue.length - QUEUE_MAX);
    var snapshot = JSON.stringify(queue);
    writes = writes.then(function () {
      return config ? setItem("queue", config.uid, snapshot) : null;
    });
    return writes;
  }

  function saveRecording(running) {
    if (!config) return Promise.resolve();
    var payload = JSON.stringify({
      uid: config.uid,
      running: !!running,
      startedAt: running ? startedAt : null,
      source: "offline",
      updatedAt: Date.now(),
    });
    writes = writes.then(function () {
      return setItem("recording", config.uid, payload);
    });
    return writes;
  }

  function haversine(aLat, aLng, bLat, bLng) {
    var R = 6371000;
    var r = Math.PI / 180;
    var dLat = (bLat - aLat) * r;
    var dLng = (bLng - aLng) * r;
    var s =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function persistQueueNow() {
    // Used for sync localStorage write before a redirect on same-origin.
    if (!config) return;
    if (queue.length > QUEUE_MAX) queue = queue.slice(queue.length - QUEUE_MAX);
    if (!usePrefs()) {
      try {
        localStorage.setItem(LS_QUEUE_PREFIX + config.uid, JSON.stringify(queue));
      } catch (e) {}
    } else {
      saveQueue();
    }
  }

  function queueFix(lat, lng, acc) {
    var t = Date.now();
    if (t - lastQueuedAt < SEND_EVERY_MS) return;
    if (lastPos) {
      var moved = haversine(lastPos.lat, lastPos.lng, lat, lng);
      if (moved < MIN_MOVE_M && t - lastQueuedAt < KEEPALIVE_MS) return;
    }
    lastQueuedAt = t;
    lastPos = { lat: lat, lng: lng };
    seq += 1;

    var body = JSON.stringify({
      lat: Number(lat.toFixed(5)),
      lng: Number(lng.toFixed(5)),
      accuracy: acc == null ? null : Number(acc),
      seq: seq,
      tripId: null,
      ts: t,
    });
    queue.push({ body: body, ts: t });
    recorded += 1;
    while (
      queue.length > QUEUE_MAX ||
      (queue.length > 0 && t - queue[0].ts > QUEUE_MAX_AGE_MS)
    ) {
      queue.shift();
    }
    lastError = null;
    saveQueue();
    render();

    if (!NATIVE) {
      if (navigator.onLine === false) return;
      if (!flushing) flushSameOrigin();
    }
  }

  function onPosition(lat, lng, acc) {
    if (typeof lat !== "number" || typeof lng !== "number") return;
    if (!isFinite(lat) || !isFinite(lng)) return;
    accuracy = acc == null ? null : Number(acc);
    queueFix(lat, lng, accuracy);
  }

  function stopWatch() {
    if (watchId != null && navigator.geolocation) {
      try {
        navigator.geolocation.clearWatch(watchId);
      } catch (e) {}
      watchId = null;
    }
    if (nativeWatchId != null) {
      var bg = nativePlugin("BackgroundGeolocation");
      if (bg && typeof bg.removeWatcher === "function") {
        Promise.resolve(bg.removeWatcher({ id: nativeWatchId })).catch(function () {});
      }
      nativeWatchId = null;
    }
  }

  function startBrowserWatch() {
    if (!navigator.geolocation) {
      lastError = "No GPS on this device";
      render();
      return;
    }
    watchId = navigator.geolocation.watchPosition(
      function (pos) {
        onPosition(pos.coords.latitude, pos.coords.longitude, pos.coords.accuracy);
      },
      function (err) {
        lastError = err && err.code === 1 ? "Location permission denied" : "GPS unavailable";
        render();
      },
      { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 }
    );
  }

  function startWatch() {
    stopWatch();
    watchFallback = false;
    if (NATIVE) {
      var bg = nativePlugin("BackgroundGeolocation");
      if (bg && typeof bg.addWatcher === "function") {
        try {
          var res = bg.addWatcher(
            {
              backgroundTitle: "Transport is broadcasting",
              backgroundMessage:
                "Recording your bus position offline. Open Transport when back online.",
              requestPermissions: true,
              stale: false,
              distanceFilter: 0,
            },
            function (position, error) {
              if (error) {
                if (!watchFallback) {
                  lastError = "GPS unavailable";
                  render();
                }
                return;
              }
              if (!position) return;
              onPosition(position.latitude, position.longitude, position.accuracy);
            }
          );
          Promise.resolve(res).then(
            function (id) {
              if (!recording || watchFallback || watchId != null) {
                if (id && typeof bg.removeWatcher === "function") {
                  Promise.resolve(bg.removeWatcher({ id: id })).catch(function () {});
                }
                return;
              }
              nativeWatchId = id;
            },
            function () {
              if (!recording) return;
              watchFallback = true;
              startBrowserWatch();
            }
          );
          return;
        } catch (e) {
          /* fall through to browser geolocation */
        }
      }
    }
    watchFallback = true;
    startBrowserWatch();
  }

  function pruneQueue(now) {
    var before = queue.length;
    while (queue.length > 0 && now - queue[0].ts > QUEUE_MAX_AGE_MS) queue.shift();
    return before !== queue.length;
  }

  function flushSameOrigin() {
    if (NATIVE || flushing) return;
    if (navigator.onLine === false) return;
    if (Date.now() < retryAfterUntil) return;
    if (queue.length === 0) {
      maybeGoLive();
      return;
    }
    flushing = true;
    (function next() {
      var now = Date.now();
      var pruned = pruneQueue(now);
      if (pruned) saveQueue();
      if (queue.length === 0) {
        flushing = false;
        render();
        maybeGoLive();
        return;
      }
      var head = queue[0];
      fetch("/api/positions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: head.body,
        credentials: "same-origin",
        cache: "no-store",
        keepalive: true,
      })
        .then(function (res) {
          if (res.status === 429) {
            var ra = Number(res.headers.get("Retry-After"));
            var wait = isFinite(ra) && ra > 0 ? ra * 1000 : 5000;
            retryAfterUntil = Date.now() + wait;
            flushing = false;
            render();
            setTimeout(flushSameOrigin, Math.min(Math.max(wait, 2000), 30000));
            return;
          }
          if (res.status === 408 || res.status >= 500) {
            flushing = false;
            render();
            setTimeout(flushSameOrigin, 10000);
            return;
          }
          if (res.status >= 200 && res.status < 300) {
            queue.shift();
            persistQueueNow();
            render();
            next();
            return;
          }
          if (res.status === 401) {
            // Session revoked/expired: none of these can ever be accepted.
            queue = [];
            persistQueueNow();
            flushing = false;
            render();
            return;
          }
          if (res.status === 403) {
            // Bus unassigned / password change pending — keep and retry.
            flushing = false;
            render();
            setTimeout(flushSameOrigin, 30000);
            return;
          }
          // Other 4xx: malformed ping retrying can never succeed.
          queue.shift();
          persistQueueNow();
          next();
        })
        .catch(function () {
          flushing = false;
          render();
        });
    })();
  }

  function probeFetch(url) {
    return fetch(url, {
      method: "GET",
      mode: NATIVE ? "no-cors" : "same-origin",
      cache: "no-store",
      credentials: NATIVE ? "omit" : "same-origin",
    })
      .then(function () {
        return true;
      })
      .catch(function () {
        return false;
      });
  }

  function probe(url) {
    if (NATIVE) {
      var http = nativePlugin("CapacitorHttp");
      if (http && typeof http.get === "function") {
      try {
        return Promise.resolve(
          http.get({
            url: url,
            connectTimeout: 8000,
            readTimeout: 8000,
          })
        )
          .then(function (r) {
            if (r && r.status > 0 && r.status < 500) return true;
            return probeFetch(url);
          })
          .catch(function () {
            return probeFetch(url);
          });
      } catch (e) {
        /* fall through to fetch */
      }
      }
    }
    return probeFetch(url);
  }

  function maybeGoLive() {
    if (redirecting) return;
    if (navigator.onLine === false) return;
    if (NATIVE) {
      if (!config) return;
      var origin = config.origin || DEFAULT_ORIGIN;
      redirecting = true;
      probe(origin + "/api/live").then(function (ok) {
        if (!ok) {
          redirecting = false;
          return;
        }
        writes.then(function () {
          location.replace(
            origin + "/driver" + (recording ? "?resume=1" : "")
          );
        });
      });
      return;
    }
    // Only the SW-served /driver navigation returns to the live app; a
    // direct visit to /offline-driver.html stays put.
    if (location.pathname !== "/driver" && location.pathname.indexOf("/driver/") !== 0) return;
    redirecting = true;
    probe("/api/live").then(function (ok) {
      if (!ok) {
        redirecting = false;
        return;
      }
      location.replace("/driver" + (recording ? "?resume=1" : ""));
    });
  }

  function startRecording() {
    if (recording || !config) return;
    recording = true;
    if (!startedAt) startedAt = Date.now();
    saveRecording(true);
    startWatch();
    render();
    if (!NATIVE) flushSameOrigin();
  }

  function stopRecording() {
    if (!recording) return;
    recording = false;
    stopWatch();
    saveRecording(false);
    render();
    if (!NATIVE && queue.length > 0) flushSameOrigin();
  }

  function toggle() {
    if (recording) stopRecording();
    else startRecording();
  }

  function setText(node, text) {
    if (node) node.textContent = text;
  }

  function render() {
    if (!config) {
      if (el.setup) el.setup.hidden = false;
      if (el.recorder) el.recorder.hidden = true;
      setText(el.name, "Offline recorder");
      setText(el.vehicle, "No driver profile on this device yet");
      return;
    }
    if (el.setup) el.setup.hidden = true;
    if (el.recorder) el.recorder.hidden = false;
    setText(el.name, config.name || "Driver");
    setText(el.vehicle, config.vehicleLabel || config.vehicleId || "No bus assigned");

    var online = navigator.onLine !== false;
    var status;
    if (recording) {
      status = online
        ? NATIVE
          ? "Recording · waiting for the app to send"
          : "Recording · queue sending"
        : "Recording · offline, queued on device";
    } else if (queue.length > 0) {
      status = "Stopped · " + queue.length + " ping" + (queue.length === 1 ? "" : "s") + " queued";
    } else {
      status = "Not recording";
    }
    setText(el.statusText, status);
    if (el.pill) {
      el.pill.className = "pill" + (recording ? " on" : "") + (lastError && recording ? " err" : "");
    }
    if (el.toggle) {
      el.toggle.className = "big" + (recording ? " stop" : " out");
      el.toggle.textContent = recording ? "STOP" : "START";
    }
    setText(el.recorded, String(recorded));
    setText(el.queued, String(queue.length));
    setText(el.accuracy, accuracy == null ? "—" : Math.round(accuracy) + " m");
    if (el.hint) {
      if (lastError) {
        el.hint.textContent = lastError;
      } else if (NATIVE) {
        el.hint.textContent =
          "Pings are stored on this device even with the screen locked. When the server is reachable again, Transport opens and sends them automatically.";
      } else {
        el.hint.textContent =
          "Keep this screen open while recording. Pings are saved on this device and sent automatically when signal returns.";
      }
    }
  }

  function boot() {
    if (el.retry) {
      el.retry.addEventListener("click", function () {
        location.reload();
      });
    }
    if (el.toggle) el.toggle.addEventListener("click", toggle);
    window.addEventListener("online", function () {
      render();
      if (NATIVE) maybeGoLive();
      else if (queue.length > 0) flushSameOrigin();
      else maybeGoLive();
    });
    window.addEventListener("offline", render);
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState !== "visible") return;
      if (NATIVE) maybeGoLive();
      else if (queue.length > 0 && navigator.onLine !== false) flushSameOrigin();
    });
    setInterval(function () {
      if (navigator.onLine === false) return;
      if (NATIVE) maybeGoLive();
      else if (!flushing && queue.length > 0) flushSameOrigin();
      else if (!NATIVE) maybeGoLive();
    }, FLUSH_RETRY_MS);
    setInterval(function () {
      if (NATIVE && navigator.onLine !== false) maybeGoLive();
    }, 5000);

    getItem("config", null).then(function (rawConfig) {
      config = parseConfig(rawConfig);
      if (!config) {
        render();
        return;
      }
      return Promise.all([
        getItem("queue", config.uid),
        getItem("recording", config.uid),
      ]).then(function (parts) {
        queue = parseQueue(parts[0]);
        var rec = parseRecording(parts[1]);
        var resume =
          rec &&
          rec.running &&
          rec.uid === config.uid &&
          rec.startedAt &&
          Date.now() - Number(rec.startedAt) < 16 * 3600 * 1000;
        if (resume) {
          startedAt = Number(rec.startedAt) || Date.now();
          recording = true;
          startWatch();
        }
        // Seed seq above anything already queued so replayed order is stable.
        for (var i = 0; i < queue.length; i++) {
          try {
            var b = JSON.parse(queue[i].body);
            if (b && typeof b.seq === "number" && b.seq > seq) seq = b.seq;
          } catch (e) {}
        }
        render();
        if (navigator.onLine !== false) {
          if (NATIVE) maybeGoLive();
          else if (queue.length > 0) flushSameOrigin();
          else maybeGoLive();
        }
      });
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
