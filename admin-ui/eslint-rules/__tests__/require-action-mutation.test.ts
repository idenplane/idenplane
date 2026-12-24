import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import plugin from '../require-action-mutation.js';

const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const hook = "import { useMutation } from '@tanstack/react-query'; ";
const errors = [{ messageId: 'feedback' }];

tester.run('require-action-mutation', plugin.rules['require-action-mutation'], {
  valid: [
    "useActionMutation({ mutationFn, success: ['common', 'status.saved'] })",
    hook + "useMutation({ mutationFn, meta: { feedback: 'local' } })",
    hook + "useMutation({ meta: { feedback: 'local' as const } } satisfies Options)",
    hook + "function other(useMutation) { useMutation({}) }",
    "import { useMutation } from 'another-library'; useMutation({})",
  ],
  invalid: [
    { code: hook + 'useMutation({ mutationFn, onSuccess })', errors },
    { code: hook + "useMutation({ feedback: 'local' })", errors },
    { code: hook + "useMutation({ meta: { feedback: 'silent' } })", errors },
    { code: "import { useMutation as write } from '@tanstack/react-query'; write<void>(opts)", errors },
    { code: "import * as query from '@tanstack/react-query'; query.useMutation({})", errors },
    { code: "import * as query from '@tanstack/react-query'; query['useMutation']({})", errors },
  ],
});
