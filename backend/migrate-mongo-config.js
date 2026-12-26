'use strict';

require('dotenv').config();

const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/alumni-network';

const getDatabaseName = (uri) => {
    try {
        const parsed = new URL(uri);
        const name = parsed.pathname.replace(/^\/+/, '');
        return name || 'alumni-network';
    } catch (_) {
        return 'alumni-network';
    }
};

module.exports = {
    mongodb: {
        url: mongoUri,
        databaseName: getDatabaseName(mongoUri),
        options: {
            serverSelectionTimeoutMS: 10000,
        },
    },
    migrationsDir: 'migrations',
    changelogCollectionName: 'changelog',
    migrationFileExtension: '.js',
    useFileHash: false,
    moduleSystem: 'commonjs',
};
