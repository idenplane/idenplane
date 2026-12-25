function unwrap(node) {
  while (node?.type === 'TSAsExpression' || node?.type === 'TSSatisfiesExpression') {
    node = node.expression
  }
  return node
}

function property(object, name) {
  object = unwrap(object)
  if (object?.type !== 'ObjectExpression') return
  const entry = object.properties.findLast((item) =>
    item.type === 'Property' && !item.computed && (item.key.name ?? item.key.value) === name,
  )
  return unwrap(entry?.value)
}

function queryImport(source, identifier) {
  if (identifier.type !== 'Identifier') return
  for (let scope = source.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name)
    if (!variable) continue
    const definition = variable.defs[0]
    if (definition?.type === 'ImportBinding' && definition.parent.source.value === '@tanstack/react-query') {
      return definition.node
    }
    return
  }
}

export default {
  rules: {
    'require-action-mutation': {
      meta: {
        type: 'suggestion',
        schema: [],
        messages: {
          feedback: "Use useActionMutation or declare meta: { feedback: 'local' } and show the outcome here.",
        },
      },
      create(context) {
        return {
          CallExpression(node) {
            const { callee } = node
            if (callee.type === 'MemberExpression') {
              const name = callee.computed ? callee.property.value : callee.property.name
              if (name !== 'useMutation' || queryImport(context.sourceCode, callee.object)?.type !== 'ImportNamespaceSpecifier') return
            } else if (queryImport(context.sourceCode, callee)?.imported?.name !== 'useMutation') return
            const feedback = property(property(node.arguments[0], 'meta'), 'feedback')
            if (feedback?.type !== 'Literal' || feedback.value !== 'local') {
              context.report({ node: callee, messageId: 'feedback' })
            }
          },
        }
      },
    },
  },
}
