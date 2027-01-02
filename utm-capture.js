(function () {
  "use strict";

  try {
    var STORAGE_KEY = "utm-capture:v1";
    var TTL = 30 * 24 * 60 * 60 * 1000;
    var now = Date.now();
    var controls = /[\u0000-\u001f\u007f-\u009f]/g;
    var stores = [];
    var state = { first: null, last: null };

    ["localStorage", "sessionStorage"].forEach(function (name) {
      try {
        stores.push(window[name]);
      } catch (_) {}
    });

    function clean(value) {
      return String(value).replace(controls, "").slice(0, 100);
    }

    function cleanParams(source) {
      var result = Object.create(null);
      if (!source || typeof source !== "object") return result;

      Object.keys(source).forEach(function (key) {
        if (/^utm_/i.test(key) && typeof source[key] === "string") {
          result[key.replace(controls, "").toLowerCase()] = clean(source[key]);
        }
      });
      return result;
    }

    function validTouch(touch) {
      if (
        !touch ||
        typeof touch.at !== "number" ||
        !Number.isFinite(touch.at) ||
        touch.at > now ||
        now - touch.at >= TTL
      ) return null;

      var params = cleanParams(touch.params);
      return Object.keys(params).length ? { at: touch.at, params: params } : null;
    }

    stores.forEach(function (storage) {
      try {
        var raw = storage.getItem(STORAGE_KEY);
        if (!raw) return;

        var saved = JSON.parse(raw);
        var candidate = {
          first: validTouch(saved.first),
          last: validTouch(saved.last)
        };

        if (!candidate.first && !candidate.last) {
          storage.removeItem(STORAGE_KEY);
          return;
        }

        if (
          candidate.last &&
          (!state.last || candidate.last.at > state.last.at)
        ) state = candidate;
      } catch (_) {}
    });

    var landing = Object.create(null);
    new URLSearchParams(window.location.search).forEach(function (value, key) {
      if (/^utm_/i.test(key)) {
        landing[key.replace(controls, "").toLowerCase()] = clean(value);
      }
    });

    if (Object.keys(landing).length) {
      var touch = { at: now, params: landing };
      if (!state.first) state.first = touch;
      state.last = touch;
    }

    // The state object also serves as the in-memory fallback.
    if (state.last) {
      for (var s = 0; s < stores.length; s++) {
        try {
          stores[s].setItem(STORAGE_KEY, JSON.stringify(state));
          break;
        } catch (_) {}
      }
    } else {
      return;
    }

    function pairs(params) {
      return Object.keys(params).sort().map(function (key) {
        return [key, params[key]];
      });
    }

    var last = pairs(state.last.params);
    var first = state.first ? pairs(state.first.params) : [];
    var different = first.length > 0 &&
      JSON.stringify(first) !== JSON.stringify(last);

    var fields = last.slice();
    var usedNames = Object.create(null);
    fields.forEach(function (pair) { usedNames[pair[0]] = true; });

    // First-touch fields normally use utm_first_source, utm_first_medium, etc.
    if (different) {
      first.forEach(function (pair) {
        var name = "utm_first_" + pair[0].slice(4);
        while (usedNames[name]) name = "utm_first_" + name.slice(4);
        usedNames[name] = true;
        fields.push([name, pair[1]]);
      });
    }

    function describe(items) {
      return items.map(function (pair) {
        return pair[0] + "=" + pair[1];
      }).join("; ");
    }

    var campaign = "Campaign (last touch): " + describe(last);
    if (different) {
      campaign += "\r\nCampaign (first touch): " + describe(first);
    }

    function decode(value) {
      try {
        return decodeURIComponent(value);
      } catch (_) {
        return value;
      }
    }

    function decorateMailto(href) {
      var hashIndex = href.indexOf("#");
      var fragment = hashIndex < 0 ? "" : href.slice(hashIndex);
      var main = hashIndex < 0 ? href : href.slice(0, hashIndex);
      var queryIndex = main.indexOf("?");
      var address = queryIndex < 0 ? main : main.slice(0, queryIndex);
      var parts = queryIndex < 0 ? [] : main.slice(queryIndex + 1).split("&");
      var bodyIndex = -1;

      for (var i = 0; i < parts.length; i++) {
        var equals = parts[i].indexOf("=");
        var name = equals < 0 ? parts[i] : parts[i].slice(0, equals);
        if (decode(name).toLowerCase() === "body") {
          bodyIndex = i;
          break;
        }
      }

      var body = "";
      if (bodyIndex >= 0) {
        var separator = parts[bodyIndex].indexOf("=");
        body = separator < 0 ? "" : decode(parts[bodyIndex].slice(separator + 1));
      }

      // Compare normalized newlines without changing the existing body text.
      var normalized = body.replace(/\r\n?/g, "\n");
      var block = campaign.replace(/\r\n/g, "\n");
      if (("\n" + normalized + "\n").indexOf("\n" + block + "\n") >= 0) {
        return href;
      }

      body += (body ? "\r\n\r\n" : "") + campaign;
      var encoded = "body=" + encodeURIComponent(body);

      if (bodyIndex >= 0) parts[bodyIndex] = encoded;
      else parts.push(encoded);

      return address + "?" + parts.join("&") + fragment;
    }

    function isHost(host, domain) {
      return host === domain || host.endsWith("." + domain);
    }

    function stripePart(items) {
      return describe(items).replace(/[^A-Za-z0-9_-]/g, "_");
    }

    var reference = "last_" + stripePart(last).slice(0, different ? 115 : 195);
    if (different) reference += "_first_" + stripePart(first);
    reference = reference.slice(0, 200);

    function processLink(link) {
      try {
        var href = link.getAttribute("href");
        if (!href) return;

        if (/^mailto:/i.test(href)) {
          var decorated = decorateMailto(href);
          if (decorated !== href) link.setAttribute("href", decorated);
          return;
        }

        var url = new URL(href, document.baseURI);
        if (url.protocol !== "https:" && url.protocol !== "http:") return;
        var host = url.hostname.toLowerCase();

        if (host === "buy.stripe.com") {
          if (!url.searchParams.has("client_reference_id")) {
            url.searchParams.set("client_reference_id", reference);
            link.setAttribute("href", url.href);
          }
          return;
        }

        var booking =
          isHost(host, "cal.com") ||
          isHost(host, "calendly.com") ||
          host === "meetings.hubspot.com" ||
          (isHost(host, "hubspot.com") && /^\/meetings(?:\/|$)/i.test(url.pathname)) ||
          isHost(host, "acuityscheduling.com") ||
          isHost(host, "tidycal.com");

        if (!booking) return;

        var changed = false;
        fields.forEach(function (pair) {
          var existing = url.searchParams.getAll(pair[0]);
          if (existing.length !== 1 || existing[0] !== pair[1]) {
            url.searchParams.set(pair[0], pair[1]);
            changed = true;
          }
        });
        if (changed) link.setAttribute("href", url.href);
      } catch (_) {}
    }

    function processForm(form) {
      try {
        if (!form.querySelector("input")) return;
        if (
          !form.hasAttribute("data-utm-capture") &&
          !form.querySelector('input[type="email" i]')
        ) return;

        var hidden = Array.prototype.slice.call(
          form.querySelectorAll('input[type="hidden" i]')
        );

        fields.forEach(function (pair) {
          var matches = hidden.filter(function (input) {
            return input.name === pair[0];
          });

          if (!matches.length) {
            var input = document.createElement("input");
            input.type = "hidden";
            input.name = pair[0];
            input.value = pair[1];
            form.appendChild(input);
          } else {
            matches.forEach(function (input) {
              if (input.value !== pair[1]) input.value = pair[1];
            });
          }
        });
        // Submission handlers, actions, methods and disabled states stay intact.
      } catch (_) {}
    }

    function scan(root) {
      try {
        if (root.nodeType === 1) {
          if (root.matches("a[href], area[href]")) processLink(root);
          var form = root.closest("form");
          if (form) processForm(form);
        }

        if (!root.querySelectorAll) return;
        root.querySelectorAll("a[href], area[href]").forEach(processLink);
        root.querySelectorAll("form").forEach(processForm);
      } catch (_) {}
    }

    ["click", "auxclick", "contextmenu"].forEach(function (type) {
      document.addEventListener(type, function (event) {
        var target = event.target;
        if (target && target.nodeType !== 1) target = target.parentElement;
        var link = target && target.closest("a[href], area[href]");
        if (link) processLink(link);
      }, true);
    });

    document.addEventListener("submit", function (event) {
      if (event.target && event.target.matches("form")) {
        processForm(event.target);
      }
    }, true);

    document.addEventListener("DOMContentLoaded", function () {
      scan(document);
    });

    scan(document);

    if (window.MutationObserver) {
      new MutationObserver(function (records) {
        var roots = new Set();
        records.forEach(function (record) { roots.add(record.target); });
        roots.forEach(scan);
      }).observe(document, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["href", "type", "name", "data-utm-capture"]
      });
    }
  } catch (_) {
    // Attribution must never interrupt the page.
  }
}());
