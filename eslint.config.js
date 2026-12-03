export default [
    {
        files: ['src/**/*.js', 'tests/**/*.js'],
        languageOptions: {
            ecmaVersion: 2024,
            sourceType: 'module',
            globals: {
                global: 'readonly', console: 'readonly', log: 'readonly', logError: 'readonly',
                imports: 'readonly', process: 'readonly', setTimeout: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
            },
        },
        rules: {
            'no-unused-vars': ['error', {argsIgnorePattern: '^_', varsIgnorePattern: '^_'}],
            'no-undef': 'error',
            'prefer-const': 'error',
            'eqeqeq': ['error', 'always', {null: 'ignore'}],
        },
    },
];
