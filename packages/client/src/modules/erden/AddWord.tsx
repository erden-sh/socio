import { useEffect, useId, useState, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    ERDEN_PROJECT_CODES,
    ERDEN_WORD_LIMITS,
    type AddErdenWordBody,
    type ErdenWord,
    type ErdenWordAdded,
} from '@socio/shared/erden/api';
import { calledOf, readsAs } from '@socio/shared/erden/called';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { useShell } from '../../shell/shell-context';

import { LeaveDialog, type Leaving } from './LeaveDialog';
import { useWait } from './use-wait';
import { useWriting } from './use-writing';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

/** Adds a word: what it is called and what it means. It is one save. */
export function AddWord({
    project,
    words,
    leadTo,
    onAdded,
    onClose,
}: {
    /** The project's id. */
    project: string;
    /** The words that show: one that is there already isn't added twice. */
    words: readonly ErdenWord[];
    /** A link to one of them. */
    leadTo?: (word: number, children: ReactNode) => ReactNode;
    onAdded: (added: ErdenWordAdded, word: AddErdenWordBody) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const { setDirty } = useShell();
    const id = useId();
    const [label, setLabel] = useState('');
    const [meaning, setMeaning] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [seconds, wait] = useWait();
    const [leaving, setLeaving] = useState<Leaving>();
    const dirty = !!label.trim() || !!meaning.trim();
    useEffect(() => {
        setDirty(dirty, { leaves: () => true, ask: setLeaving });
        return () => setDirty(false);
    }, [dirty, setDirty]);

    /** What the server knows as a word already, under a name that doesn't show here. */
    const [taken, setTaken] = useState<{ wanted: string; iri: string }>();
    const wanted = readsAs(label);
    /** Whatever a word is called, in any file: the server adds none of them twice. */
    const namesOf = (word: ErdenWord) => [calledOf(word), ...word.also.flatMap(({ labels }) => labels)];
    const twin = wanted
        ? words.findIndex(
              (word) =>
                  namesOf(word).some(({ text }) => readsAs(text) === wanted) ||
                  (taken?.wanted === wanted && taken.iri === word.iri),
          )
        : -1;
    /** The name of it that reads the same or, when that one doesn't show here, the one that does. */
    const twinName =
        twin < 0
            ? ''
            : (namesOf(words[twin]!).find(({ text }) => readsAs(text) === wanted) ?? calledOf(words[twin]!)).text;
    const ready = !busy && !seconds && twin < 0 && !!label.trim() && !!meaning.trim();
    const add = async () => {
        if (!ready) {
            return;
        }
        setBusy(true);
        setError('');
        const word = { label: label.trim(), meaning: meaning.trim() };
        try {
            onAdded(await api(`/erden/projects/${encodeURIComponent(project)}/words`, 'POST', word), word);
            return;
        } catch (failure) {
            const { code, params } = failure instanceof ApiError ? failure : {};
            const there = params?.iri;
            if (code === ERDEN_PROJECT_CODES.saveLimit && typeof params?.seconds === 'number') {
                wait(params.seconds);
            } else if (code === ERDEN_PROJECT_CODES.wordTaken && words.some(({ iri }) => iri === there)) {
                setTaken({ wanted, iri: String(there) });
            } else {
                setError(errorText(failure, t('erden:write.failed')));
            }
        }
        setBusy(false);
    };
    return (
        <form
            data-slot="erden-add-word"
            className="grid gap-3 text-left"
            onSubmit={(event) => {
                event.preventDefault();
                void add();
            }}
        >
            {(!!seconds || error) && (
                <p role="alert" className="rounded-xl bg-muted px-4 py-3 text-sm wrap-anywhere">
                    {seconds ? t('erden:write.wait') : error}
                </p>
            )}
            <div className="grid gap-1.5">
                <label htmlFor={`${id}-word`} className="text-sm font-medium">
                    {t('erden:write.word')}
                </label>
                <Input
                    id={`${id}-word`}
                    aria-describedby={`${id}-twin`}
                    value={label}
                    maxLength={ERDEN_WORD_LIMITS.name}
                    readOnly={busy}
                    onChange={({ target }) => setLabel(target.value)}
                    autoComplete="off"
                    autoFocus
                />
                <p id={`${id}-twin`} role="status" className="text-xs wrap-anywhere text-muted-foreground empty:hidden">
                    {twin >= 0 && (
                        <>
                            {t('erden:write.twin', { word: twinName })} {leadTo?.(twin, t('erden:write.go'))}
                        </>
                    )}
                </p>
            </div>
            <label className="grid gap-1.5 text-sm font-medium">
                {t('erden:write.meaning')}
                <Textarea
                    value={meaning}
                    maxLength={ERDEN_WORD_LIMITS.text}
                    rows={3}
                    readOnly={busy}
                    onChange={({ target }) => setMeaning(target.value)}
                />
            </label>
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                    {t('erden:edit.cancel')}
                </Button>
                <Button type="submit" disabled={!ready}>
                    {seconds ? t('erden:write.add-in', { count: seconds }) : t('erden:add.add')}
                </Button>
            </div>
            <LeaveDialog leaving={leaving} line={t('erden:leave.word')} onStay={() => setLeaving(undefined)} />
        </form>
    );
}

/** In place of the words of a project without a file, for whoever may write the first. */
export function FirstWord({
    project,
    onWriting,
    onAdded,
}: {
    project: string;
    onWriting: (writing: boolean) => void;
    onAdded: (added: ErdenWordAdded, word: AddErdenWordBody) => void;
}) {
    const { t } = useTranslation(['erden']);
    const [open, setOpen] = useState(false);
    const [closed, setClosed] = useState(false);
    useWriting(open, onWriting);
    if (open) {
        return (
            <div className="rounded-xl border p-4">
                <AddWord
                    project={project}
                    words={[]}
                    onAdded={onAdded}
                    onClose={() => {
                        setOpen(false);
                        setClosed(true);
                    }}
                />
            </div>
        );
    }
    return (
        <div className="grid justify-items-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center">
            <h2 className="text-base font-medium">{t('erden:first.title')}</h2>
            <p className="max-w-md text-sm text-muted-foreground">{t('erden:first.line')}</p>
            <Button className="mt-2 max-[700px]:min-h-11" autoFocus={closed} onClick={() => setOpen(true)}>
                {t('erden:first.add')}
            </Button>
        </div>
    );
}
