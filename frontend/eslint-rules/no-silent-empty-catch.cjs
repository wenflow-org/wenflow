/**
 * local/no-silent-empty-catch
 *
 * 拦截「catch 里把空集合写回状态」的写法：
 *   catch { list.value = [] }   // 失败被伪装成「没有数据」
 *
 * 允许的写法：
 *   - 同一 catch 里设置了 error/err/failure 类状态（赋值或声明均可）；
 *   - `throw` 重新抛出；
 *   - 调用 setError / markError / reportError 之类的显式失败通道。
 *
 * 确属可忽略的辅助数据（公告横幅、次级元数据等），用
 * `// eslint-disable-next-line local/no-silent-empty-catch -- 原因` 显式豁免，
 * 让「为什么可以吞」留在代码里，而不是消失。
 */
module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: '禁止在 catch 中用空集合冒充空态（吞掉失败信号）'
    },
    schema: [],
    messages: {
      silent:
        'catch 里把空集合写回状态会吞掉失败信号：请设置 error 状态或改用 usePageData；确属可忽略的辅助数据，加 eslint-disable-next-line 并写明原因。'
    }
  },
  create(context) {
    const sourceCode = context.sourceCode || context.getSourceCode()
    const visitorKeys = sourceCode.visitorKeys

    function walk(node, visit) {
      if (!node || typeof node.type !== 'string') return
      visit(node)
      const keys = visitorKeys[node.type] || []
      for (const key of keys) {
        const child = node[key]
        if (Array.isArray(child)) {
          for (const item of child) walk(item, visit)
        } else if (child && typeof child.type === 'string') {
          walk(child, visit)
        }
      }
    }

    function unwrap(node) {
      let current = node
      while (
        current &&
        (current.type === 'TSAsExpression' ||
          current.type === 'TSNonNullExpression' ||
          current.type === 'TSTypeAssertion' ||
          current.type === 'ChainExpression')
      ) {
        current = current.expression
      }
      return current
    }

    function isEmptyCollection(node) {
      const value = unwrap(node)
      if (!value) return false
      if (value.type === 'ArrayExpression') return value.elements.length === 0
      if (value.type === 'ObjectExpression') return value.properties.length === 0
      if (value.type === 'NewExpression') {
        const callee = value.callee
        const name = callee && callee.type === 'Identifier' ? callee.name : ''
        return (name === 'Map' || name === 'Set') && value.arguments.length === 0
      }
      return false
    }

    function targetName(node) {
      const value = unwrap(node)
      if (!value) return ''
      if (value.type === 'Identifier') return value.name
      if (value.type === 'MemberExpression') {
        const objectName = targetName(value.object)
        let propertyName = ''
        if (!value.computed && value.property && value.property.type === 'Identifier') {
          propertyName = value.property.name
        } else if (value.computed && value.property && value.property.type === 'Literal') {
          propertyName = String(value.property.value)
        }
        // 关键：Vue 的 ref 状态是 `monthFailed.value = true`，错误信号在对象名上而不是 value 属性上
        if (!propertyName) return objectName
        return objectName ? `${objectName}.${propertyName}` : propertyName
      }
      return ''
    }

    function calleeName(node) {
      const value = unwrap(node)
      if (!value) return ''
      if (value.type === 'Identifier') return value.name
      if (value.type === 'MemberExpression') return targetName(value)
      return ''
    }

    function isErrorTarget(node) {
      return /error|err|failure|failed/i.test(targetName(node))
    }

    function hasErrorSignal(block) {
      let found = false
      walk(block, (node) => {
        if (found) return
        if (node.type === 'ThrowStatement') found = true
        else if (node.type === 'AssignmentExpression') {
          if (isErrorTarget(node.left)) found = true
          else if (
            node.right &&
            node.right.type === 'Literal' &&
            typeof node.right.value === 'string' &&
            /error|failed|failure/i.test(node.right.value)
          ) {
            // `usageState.value = 'failed'` 这类字符串状态同样是失败通道
            found = true
          }
        } else if (node.type === 'VariableDeclarator' && isErrorTarget(node.id)) found = true
        else if (node.type === 'CallExpression') {
          const name = calleeName(node.callee)
          if (
            /setError|markError|reportError|reportFailure/i.test(name) ||
            /^(toast|notify|message|elMessage|ElMessage)\.error$/.test(name)
          ) {
            found = true
          }
        }
      })
      return found
    }

    return {
      CatchClause(node) {
        let emptyAssignment = null
        walk(node.body, (child) => {
          if (!emptyAssignment && child.type === 'AssignmentExpression' && isEmptyCollection(child.right)) {
            emptyAssignment = child
          }
        })
        if (emptyAssignment && !hasErrorSignal(node.body)) {
          context.report({ node, messageId: 'silent' })
        }
      }
    }
  }
}
