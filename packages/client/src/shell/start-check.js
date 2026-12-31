(function () {
    var element = document.currentScript;
    var over = false;
    var typed = false;
    var tried = false;
    var notice;
    function shift(transform) {
        var root = document.getElementById('root');
        if (root) {
            root.style.transform = transform;
        }
    }
    function show() {
        if (over || notice) {
            return;
        }
        var words = element.dataset;
        notice = document.createElement('div');
        var button = document.createElement('button');
        notice.setAttribute('role', 'alert');
        notice.setAttribute('data-start-notice', '');
        notice.style.cssText =
            'box-sizing:border-box;width:100%;padding:12px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText;border-bottom:1px solid GrayText';
        notice.textContent = words.message || 'Socio couldn’t finish loading.';
        button.type = 'button';
        button.textContent = words.button || 'Try again';
        button.style.cssText =
            'min-width:44px;min-height:44px;padding:8px 16px;font:inherit;background:ButtonFace;color:ButtonText;border:1px solid GrayText;border-radius:8px;cursor:pointer';
        button.onclick = function () {
            location.reload();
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
        var late = setTimeout(show, 5000);
        fetch('/healthz', { cache: 'no-store' }).then(function (answer) {
            clearTimeout(late);
            if (over || notice) {
                return;
            }
            if (answer.ok && !typed) {
                location.reload();
            } else {
                show();
            }
        }, show);
    }
    addEventListener(
        'input',
        function () {
            typed = true;
        },
        true,
    );
    addEventListener(
        'error',
        function (event) {
            var from = event.target;
            if (from && from.tagName === 'SCRIPT' && from.type === 'module') {
                failed();
            }
        },
        true,
    );
    addEventListener('unhandledrejection', function (event) {
        if (/import/i.test(String(event.reason && event.reason.message))) {
            failed();
        }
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
