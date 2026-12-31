(function () {
    var element = document.currentScript;
    var over = false;
    var typed = false;
    var tried = false;
    var lost = [];
    var notice;
    var warning;
    var leftAt = -Infinity;
    var waiting = [];
    // How long the page still counts as being left, in ms.
    function leaving() {
        return Math.max(0, leftAt + 10000 - performance.now());
    }
    // While the page is being left, the browser cancels the files under way, so a lost one says
    // nothing, and a reload would cancel the leaving. `work` waits until the page is still here
    // 10 seconds later (it was a download, or the person stayed), or shown again from the browser's
    // memory. A page that is gone never does it.
    function whenStaying(work) {
        if (!leaving()) {
            work();
        } else if (waiting.push(work) === 1) {
            setTimeout(stay, leaving());
        }
    }
    function stay() {
        if (leaving()) {
            setTimeout(stay, leaving());
        } else {
            waiting.splice(0).forEach(function (work) {
                work();
            });
        }
    }
    window.__socioWhenStaying = whenStaying;
    addEventListener('beforeunload', function () {
        leftAt = performance.now();
    });
    addEventListener('pageshow', function (event) {
        if (event.persisted) {
            leftAt = -Infinity;
            stay();
        }
    });
    // For a reload that doesn't ask: React Router's own, when a route's file is lost.
    if (window.navigation) {
        window.navigation.addEventListener('navigate', function (event) {
            if (event.navigationType === 'reload' && !event.userInitiated && event.cancelable && leaving()) {
                event.preventDefault();
                whenStaying(reload);
            }
        });
    }
    function shift(transform) {
        var root = document.getElementById('root');
        if (root) {
            root.style.transform = transform;
        }
    }
    function colors(dark) {
        return dark ? 'background:#161616;color:#fff' : 'background:#fff;color:#161616';
    }
    function warnTyped() {
        warning.hidden = !typed;
        warning.textContent = typed ? element.dataset.typed || 'Trying again clears what you typed.' : '';
    }
    function show() {
        if (over || notice) {
            return;
        }
        console.warn('[start-check] the app has not started; the page says so');
        var words = element.dataset;
        var scheme = document.documentElement.style.colorScheme;
        var dark = scheme ? scheme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
        notice = document.createElement('div');
        var button = document.createElement('button');
        notice.setAttribute('role', 'alert');
        notice.setAttribute('data-start-notice', '');
        notice.style.cssText =
            'box-sizing:border-box;width:100%;padding:12px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;font:16px/1.5 system-ui,sans-serif;border-bottom:1px solid;' +
            colors(dark);
        notice.textContent = words.message || 'Socio couldn’t finish loading.';
        warning = document.createElement('span');
        warnTyped();
        notice.append(warning);
        button.type = 'button';
        button.textContent = words.button || 'Try again';
        button.style.cssText =
            'min-width:44px;min-height:44px;padding:8px 16px;font:inherit;border:1px solid;border-radius:8px;cursor:pointer;' +
            colors(!dark);
        button.onclick = function () {
            fetchLost(5000).then(reload, reload);
        };
        notice.append(button);
        var body = document.body;
        if (body) {
            body.style.overflow = 'auto';
            shift('translate(0)');
            body.prepend(notice);
        } else {
            document.documentElement.append(notice);
        }
    }
    // 200 or 404, once the whole answer is here. Fails on any other one, and when it takes longer than `limit`.
    function get(url, cache, limit) {
        var stop = new AbortController();
        var timer = setTimeout(function () {
            stop.abort();
        }, limit);
        return fetch(url, { cache: cache, signal: stop.signal })
            .then(function (answer) {
                if (answer.status === 404) {
                    return 404;
                }
                return answer.ok
                    ? answer.blob().then(function () {
                          return 200;
                      })
                    : Promise.reject();
            })
            .finally(function () {
                clearTimeout(timer);
            });
    }
    // Fetches the lost files again: "gone" when one is a 404, else "there". Fails unless each answer is one of the two.
    function fetchLost(limit) {
        var count = lost.length;
        return Promise.all(
            lost.map(function (url) {
                return get(url, 'reload', limit);
            }),
        ).then(function (answers) {
            // A file lost meanwhile has no answer yet.
            return count < lost.length ? Promise.reject() : answers.indexOf(404) < 0 ? 'there' : 'gone';
        });
    }
    function reload() {
        location.reload();
    }
    // The only way to a reload by itself: right after a check that finished, in which the server
    // answered and each lost file was there again or gone. No earlier check counts.
    function ask(until) {
        get('/healthz', 'no-store', 2000)
            .then(function (status) {
                return status === 200 ? fetchLost(2000) : Promise.reject();
            })
            .catch(function () {
                return 'unclear';
            })
            .then(function (found) {
                if (over || notice) {
                    return;
                }
                if (leaving()) {
                    return whenStaying(function () {
                        ask(until);
                    });
                }
                var left = until - performance.now();
                // Gone: the page is older than the server, and a new page helps. Only from the
                // last check, because it can also come from the older of two servers.
                if (!typed && (found === 'there' || (found === 'gone' && left <= 0))) {
                    try {
                        sessionStorage.setItem('socio:chunk-reload-at', String(Date.now()));
                    } catch {
                        return show();
                    }
                    console.warn('[start-check] a file of the page was lost; reloading once');
                    reload();
                } else if (typed || left <= 0) {
                    show();
                } else {
                    setTimeout(ask, Math.min(1000, left), until);
                }
            });
    }
    function failed() {
        if (over || tried) {
            return;
        }
        if (leaving()) {
            return whenStaying(failed);
        }
        tried = true;
        if (typed) {
            return show();
        }
        try {
            var last = Number(sessionStorage.getItem('socio:chunk-reload-at'));
            if (last && Date.now() - last < 30000) {
                return show();
            }
        } catch {
            return show();
        }
        ask(performance.now() + 5000);
    }
    addEventListener(
        'input',
        function () {
            typed = true;
            if (notice) {
                warnTyped();
            }
        },
        true,
    );
    addEventListener(
        'error',
        function (event) {
            var from = event.target;
            if (from && from.tagName === 'SCRIPT' && from.type === 'module') {
                failed();
            } else if (from && from.tagName === 'LINK' && from.rel === 'modulepreload') {
                lost.push(from.href);
            }
        },
        true,
    );
    addEventListener('unhandledrejection', function (event) {
        if (/import/i.test(String(event.reason && event.reason.message))) {
            failed();
        }
    });
    addEventListener('load', function () {
        setTimeout(function () {
            if (lost.length) {
                failed();
            }
        }, 3000);
    });
    setTimeout(show, 30000);
    window.__socioStarted = function () {
        over = true;
        if (!notice) {
            return;
        }
        if (document.body) {
            document.body.style.overflow = '';
            shift('');
        }
        notice.remove();
    };
})();
