// Task ids through the Factory plugin (socio-78 PR 6a-4). A broker counts its own tasks (`t-1`, `t-2`, …), so two
// machines can both have `t-2`: the plugin transport hands the screens each task's id with its machine,
// `t-2@beastie`, and takes the machine back from it on every request about the task. The id is opaque to the
// screens: they compare it, keep it in navigation params and hand it back, and never show it (names.ts). A
// broker reached directly gives its own ids, with no machine. Node-only, like the rest of src/net/factory.

/** Between a broker's task id and its machine: a broker's ids (`t-N`) never hold it. */
const AT = '@';

/** A task's id as the screens hold it: the broker's own, with the machine that holds it. */
export function qualifiedTaskId(machine: string, task: string): string {
    return `${task}${AT}${machine}`;
}

/** The broker's own id of a task id the screens hold (the same id when it names no machine). */
export function brokerTaskId(id: string): string {
    const at = id.indexOf(AT);
    return at < 0 ? id : id.slice(0, at);
}

/** The machine a task id names, or null when it names none (a broker reached directly). */
export function taskMachine(id: string): string | null {
    const at = id.indexOf(AT);
    return at < 0 || at === id.length - 1 ? null : id.slice(at + 1);
}
