// Maestro's JavaScript (GraalJS): the newest Google or Apple sign-in code workspace ${LETTER} emailed
// (servers.mjs --social --social-code; GET /web/outbox on SERVERS_CONTROL), into output.socialCode.
// With BEFORE (a count from an earlier MODE=count run) it waits, asking again, until more than BEFORE
// have come. MODE=count puts how many there are in output.socialCodes.
var url = 'http://localhost:' + SERVERS_CONTROL + '/web/outbox?letter=' + LETTER;
var sent = function () {
    var response = http.get(url);
    if (response.status !== 200) {
        throw new Error('GET /web/outbox answered ' + response.status + ': ' + response.body);
    }
    return json(response.body).mail.filter(function (entry) {
        return entry.socialCode;
    });
};
if (MODE === 'count') {
    output.socialCodes = sent().length;
} else {
    var before = Number(BEFORE || 0);
    var codes = sent();
    for (var attempt = 0; attempt < 400 && codes.length <= before; attempt++) {
        codes = sent();
    }
    if (codes.length <= before) {
        throw new Error('No new Google or Apple code (' + codes.length + ' sent).');
    }
    output.socialCode = codes[codes.length - 1].socialCode;
}
