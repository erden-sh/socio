(function () {
    var element = document.currentScript;
    var over = false;
    var typed = false;
    var tried = false;
    var reloading = false;
    var gone = false;
    var lost = [];
    var notice;
    var warning;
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
            fetchLost().then(reload, reload);
            setTimeout(reload, 5000);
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
    // Fetches the lost files again: whether one of them is gone (404); fails while one is still lost.
    function fetchLost() {
        return Promise.all(
            lost.map(function (url) {
                return fetch(url, { cache: 'reload' }).then(function (answer) {
                    if (answer.status === 404) {
                        return true;
                    }
                    return answer.ok
                        ? answer.blob().then(function () {
                              return false;
                          })
                        : Promise.reject();
                });
            }),
        ).then(function (answers) {
            return answers.indexOf(true) >= 0;
        });
    }
    function reload() {
        location.reload();
    }
    function again() {
        if (typed) {
            show();
        } else if (!over && !notice && !reloading) {
            reloading = true;
            console.warn('[start-check] a file of the page was lost; reloading once');
            reload();
        }
    }
    function ask() {
        fetch('/healthz', { cache: 'no-store' })
            .then(function (answer) {
                return answer.ok ? fetchLost() : Promise.reject();
            })
            .then(
                function (missing) {
                    gone = missing;
                    return !missing;
                },
                function () {
                    return (gone = false);
                },
            )
            .then(function (there) {
                if (there) {
                    again();
                } else if (!over && !notice && !reloading) {
                    setTimeout(ask, 1000);
                }
            });
    }
    function failed() {
        if (over || tried) {
            return;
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
            sessionStorage.setItem('socio:chunk-reload-at', String(Date.now()));
        } catch {
            return show();
        }
        setTimeout(function () {
            // A file that is gone: the page is older than the server, and a new page helps.
            // Not sooner, because the answer can come from the older of two servers.
            if (gone) {
                again();
            } else {
                show();
            }
        }, 5000);
        ask();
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
