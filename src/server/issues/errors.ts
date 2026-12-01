import { errorParamsOf, withErrorParams } from '@socio/foundation/http/error-body';

import {
    IssueConflict,
    IssueError,
    IssueForbidden,
    IssueInvalid,
    IssueNotFound,
    IssueTooLarge,
    IssueUnsupportedType,
    type IssueFailure,
} from './contract.js';

/**
 * The typed failure for a caught `IssueError`: the tag for its status, the
 * message, code and params unchanged.
 */
export function issueFailure(error: IssueError): IssueFailure {
    return withErrorParams(tagged(error), errorParamsOf(error));
}

function tagged(error: IssueError): IssueFailure {
    const { message } = error;
    const fields = error.code ? { message, code: error.code } : { message };
    switch (error.status) {
        case 400:
            return new IssueInvalid(fields);
        case 403:
            return new IssueForbidden(fields);
        case 404:
            return new IssueNotFound(fields);
        case 409:
            return new IssueConflict(fields);
        case 413:
            return new IssueTooLarge(fields);
        case 415:
            return new IssueUnsupportedType(fields);
    }
}
