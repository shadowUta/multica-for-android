module.exports = {
  preset: '@react-native/jest-preset',
  testMatch: ['<rootDir>/tests/**/*.test.tsx'],
  moduleNameMapper: { '^expo-crypto$': '<rootDir>/tests/secureRandom.cjs' },
  transform: {
    '^.+\\.(?:[jt]sx?|mjs)$': ['babel-jest', { presets: ['module:@react-native/babel-preset'] }],
  },
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?|react-native-svg|lucide-react-native)/)',
  ],
};
