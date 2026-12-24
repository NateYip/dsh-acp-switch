export default {
  extends: ['@commitlint/config-conventional'],
  // Allow product names (DSH, ACP) and generated dependency updates.
  rules: {
    'subject-case': [0],
    'header-max-length': [1, 'always', 100],
    'body-max-line-length': [1, 'always', 100],
    'footer-max-line-length': [1, 'always', 100],
  },
}
