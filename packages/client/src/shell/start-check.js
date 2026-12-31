(function () {
    var element = document.currentScript;
    var started = false;
    var typed = false;
    var tried = false;
    var lost = [];
    var notice;
    var warning;
    var leftAt = -Infinity;
    var waiting = [];
    var wentAt = -Infinity;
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
    addEventListener('beforeunload', function () {
        leftAt = performance.now();
    });
    addEventListener('pageshow', function (event) {
        if (event.persisted) {
            leftAt = -Infinity;
            stay();
        }
    });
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
        var warns = typed && !started;
        warning.hidden = !warns;
        warning.textContent = warns ? element.dataset.typed || 'Trying again clears what you typed.' : '';
    }
    function show() {
        if (notice) {
            return;
        }
        console.warn('[start-check] the app has not ' + (started ? 'loaded a page' : 'started') + '; the page says so');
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
            fetchLost(5000).then(go, go);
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
    function hide() {
        if (!notice) {
            return;
        }
        if (document.body) {
            document.body.style.overflow = '';
            shift('');
        }
        notice.remove();
        notice = undefined;
    }
    // 200 or 404, once the whole answer is here. Fails on any other one, and when it takes longer than `limit`.
    function get(url, cache, limit, read) {
        var stop = new AbortController();
        var timer = setTimeout(function () {
            stop.abort();
        }, limit);
        return fetch(url, { cache: cache, signal: stop.signal })
            .then(function (answer) {
                if (answer.status === 404) {
                    return 404;
                }
                return answer.ok ? answer[read]() : Promise.reject();
            })
            .then(function (body) {
                return body === 404 ? 404 : read === 'json' ? body : 200;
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
                return get(url, 'reload', limit, 'blob');
            }),
        ).then(function (answers) {
            // A file lost meanwhile has no answer yet.
            return count < lost.length ? Promise.reject() : answers.indexOf(404) < 0 ? 'there' : 'gone';
        });
    }
    // Whether the page itself has just reloaded. Not a flag around the call: Safari tells of a
    // reload only after it.
    function reloading() {
        return performance.now() - wentAt < 1000;
    }
    // Reloads now. Two at the same moment are one.
    function go() {
        if (!reloading()) {
            wentAt = performance.now();
            location.reload();
        }
    }
    // The one automatic reload in 30 seconds and tab: takes it, unless it's used up or can't be noted.
    function allowance() {
        try {
            var since = Date.now() - Number(sessionStorage.getItem('socio:chunk-reload-at'));
            if (since >= 0 && since < 30000) {
                return false;
            }
            sessionStorage.setItem('socio:chunk-reload-at', String(Date.now()));
            return true;
        } catch {
            return false;
        }
    }
    // The one path to every reload that nobody asked for, always in this order:
    // 1. wait until the page stays; nothing is asked, looked at or used up before;
    // 2. ask the server now (and for the files, before the app has started), 2 seconds for each request;
    // 3. if the page is being left by then, back to 1;
    // 4. take the allowance and reload, in one step;
    // 5. anything else ends in a "no", which is all this resolves to, also when the reload never came.
    // `limit` is how long it goes on asking. `kind`: the page's own check ('start'), the app
    // ('app'), or a change of account ('account', which counts its own reloads).
    function recover(kind, limit) {
        return new Promise(function (no) {
            var until;
            function begin() {
                until = performance.now() + limit;
                ask();
            }
            // The app started after all, or the page says it already.
            function late() {
                return kind === 'start' && (started || notice);
            }
            function ask() {
                if (leaving()) {
                    return whenStaying(begin);
                }
                if (late()) {
                    return no();
                }
                get('/healthz', 'no-store', 2000, 'json')
                    .then(function (health) {
                        if (health.ok !== true || health.draining) {
                            return Promise.reject();
                        }
                        return kind === 'start' ? fetchLost(2000) : 'there';
                    })
                    .catch(function () {
                        return 'unclear';
                    })
                    .then(decide);
            }
            function decide(found) {
                if (leaving()) {
                    return whenStaying(begin);
                }
                if (late()) {
                    return no();
                }
                var left = until - performance.now();
                // Gone: the page is older than the server, and a new page helps. Only from the
                // last check, because it can also come from the older of two servers.
                if (found === 'there' || (found === 'gone' && left <= 0)) {
                    if (kind === 'start' && typed) {
                        return no();
                    }
                    if (kind !== 'account' && !allowance()) {
                        return no();
                    }
                    if (kind === 'start') {
                        console.warn('[start-check] a file of the page was lost; reloading once');
                    }
                    go();
                    // Still here later: someone pressed Stop.
                    setTimeout(whenStaying, 10000, no);
                } else if (left <= 0) {
                    no();
                } else {
                    setTimeout(ask, Math.min(1000, left));
                }
            }
            whenStaying(begin);
        });
    }
    var app;
    window.__socioReload = {
        reloading: reloading,
        leaving: leaving,
        now: go,
        say: show,
        // A minute: a deployment's restart (CB-108). Several lost files share one.
        recover: function () {
            app =
                app ||
                recover('app', 60000).finally(function () {
                    app = undefined;
                });
            return app;
        },
        whenUp: function () {
            recover('account', Infinity);
        },
        hide: hide,
    };
    function say() {
        if (!started) {
            show();
        }
    }
    function failed() {
        if (!started && !tried) {
            tried = true;
            recover('start', 5000).then(say);
        }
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
    setTimeout(whenStaying, 30000, say);
    window.__socioStarted = function () {
        started = true;
        hide();
    };
})();
