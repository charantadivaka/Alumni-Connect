'use strict';

const quoteFiles = (files) => files.map((file) => `"${file}"`).join(' ');

module.exports = {
    'backend/**/*.js': (files) =>
        `node backend/node_modules/eslint/bin/eslint.js --config backend/eslint.config.js --no-warn-ignored ${quoteFiles(files)}`,
    'frontend/**/*.{js,jsx}': (files) =>
        `node frontend/node_modules/eslint/bin/eslint.js --config frontend/eslint.config.js --no-warn-ignored ${quoteFiles(files)}`,
};
