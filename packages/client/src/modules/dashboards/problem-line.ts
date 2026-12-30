import type { SpecProblem } from '@socio/shared/dataset-query/spec';

import { useErrorText } from '../../i18n/error-text';
import { useProblemText } from '../../i18n/problem-text';
import { ApiError } from '../../lib/api';

/** A definition's problem in the reader's words. */
export function useProblemLine() {
    const errorText = useErrorText(['dashboards']);
    const problemWords = useProblemText('dashboards');
    return (problem: SpecProblem) =>
        problem.code?.includes('.')
            ? errorText(new ApiError(problem.message, 400, problem.code, problem.params), problem.message)
            : problemWords(problem);
}
