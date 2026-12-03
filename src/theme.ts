import { StyleSheet } from 'react-native';

export type Palette = {
  background: string;
  text: string;
  muted: string;
  surface: string;
  secondary: string;
  border: string;
  inputBorder: string;
  primary: string;
  onPrimary: string;
  focus: string;
  brand: string;
  errorText: string;
  errorBorder: string;
  errorSurface: string;
  positive: string;
};

// Neutral surfaces and inverse primary actions reference Multica Mobile's theme.
// The actual component layout, Android control sizes, and contrast values are local.
const light: Palette = {
  background: '#ffffff',
  text: '#0a0a0a',
  muted: '#626262',
  surface: '#fafafa',
  secondary: '#f3f3f3',
  border: '#d6d6d6',
  inputBorder: '#a5a5a5',
  primary: '#171717',
  onPrimary: '#fafafa',
  focus: '#3d54d4',
  brand: '#4160d8',
  errorText: '#9f2028',
  errorBorder: '#e3a3a8',
  errorSurface: '#fff5f5',
  positive: '#237849',
};

const dark: Palette = {
  background: '#0a0a0a',
  text: '#fafafa',
  muted: '#adadad',
  surface: '#151515',
  secondary: '#242424',
  border: '#404040',
  inputBorder: '#747474',
  primary: '#fafafa',
  onPrimary: '#171717',
  focus: '#a0aaff',
  brand: '#91a0ff',
  errorText: '#ffb1b9',
  errorBorder: '#84424b',
  errorSurface: '#2b171b',
  positive: '#75d2a1',
};

export function makeTheme(colors: Palette) {
  const noticeFrame = { backgroundColor: colors.errorSurface, borderColor: colors.errorBorder, borderWidth: 1, borderRadius: 10, padding: 12 };
  const noticeText = { color: colors.errorText, fontSize: 14, lineHeight: 21 };
  return {
    colors,
    styles: StyleSheet.create({
      root: { flex: 1, backgroundColor: colors.background },
      scroll: { flex: 1 },
      page: { flexGrow: 1, alignItems: 'center', paddingHorizontal: 24, paddingBottom: 24 },
      narrowPage: { paddingHorizontal: 16 },
      content: { width: '100%', maxWidth: 440, paddingTop: 20, gap: 18 },
      shortContent: { paddingTop: 12, gap: 14 },
      masthead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
      brandMark: { width: 8, height: 8, borderRadius: 2, backgroundColor: colors.brand },
      brandName: { color: colors.text, fontSize: 17, fontWeight: '700' },
      heading: { gap: 7 },
      title: { color: colors.text, fontSize: 26, lineHeight: 33, fontWeight: '700' },
      readingStack: { gap: 12, minWidth: 0, maxWidth: '100%' },
      prose: { fontSize: 16, lineHeight: 26, color: colors.text },
      readingSectionStart: { marginTop: 8 },
      readingH1: { fontSize: 22, lineHeight: 30, fontWeight: '700', color: colors.text },
      readingH2: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: colors.text },
      readingH3: { fontSize: 17, lineHeight: 25, fontWeight: '600', color: colors.text },
      inlineCode: { fontFamily: 'monospace', backgroundColor: colors.secondary },
      readingLink: { color: colors.focus, textDecorationLine: 'underline' },
      quote: { borderStartWidth: 3, borderStartColor: colors.inputBorder, paddingStart: 12, gap: 10 },
      listItems: { gap: 6 },
      listLine: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
      listContent: { flex: 1, minWidth: 0 },
      codeFrame: { backgroundColor: colors.secondary, borderRadius: 8, maxWidth: '100%', flexGrow: 0 },
      codePadding: { paddingHorizontal: 12, paddingVertical: 8 },
      codeText: { color: colors.text, fontFamily: 'monospace', fontSize: 14, lineHeight: 22 },
      readingRule: { borderBottomColor: colors.border, borderBottomWidth: 1 },
      tableFrame: { maxWidth: '100%', flexGrow: 0 },
      tableRow: { flexDirection: 'row' },
      tableHead: { backgroundColor: colors.secondary },
      tableCell: { width: 136, padding: 8, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.inputBorder },
      body: { color: colors.muted, fontSize: 14, lineHeight: 21 },
      service: {
        backgroundColor: colors.surface, borderRadius: 10,
        paddingVertical: 4, paddingStart: 12, paddingEnd: 4,
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8,
      },
      serviceText: { flexGrow: 1, flexShrink: 1, flexBasis: 136, minWidth: 0, gap: 4 },
      serviceLabel: { color: colors.muted, fontSize: 12, fontWeight: '500' },
      origin: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '500' },
      form: { gap: 14 },
      field: { gap: 7 },
      label: { color: colors.text, fontSize: 14, fontWeight: '500' },
      input: {
        color: colors.text, backgroundColor: colors.surface, borderColor: colors.inputBorder,
        borderWidth: 1, borderRadius: 9, minHeight: 50, paddingHorizontal: 13,
        paddingVertical: 11, fontSize: 16,
      },
      inputFocused: { borderColor: colors.focus, borderWidth: 2, paddingHorizontal: 12, paddingVertical: 10 },
      descriptionInput: { minHeight: 120, textAlignVertical: 'top' },
      button: {
        backgroundColor: colors.primary, borderRadius: 9, minHeight: 48,
        justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10,
      },
      buttonSecondary: { backgroundColor: colors.secondary },
      buttonText: { color: colors.onPrimary, fontWeight: '600', fontSize: 14, textAlign: 'center', flexShrink: 1 },
      buttonWithIcon: { flexDirection: 'row', gap: 8 },
      buttonTextSecondary: { color: colors.text },
      pressed: { opacity: 0.78 },
      focusedControl: { outlineColor: colors.focus, outlineWidth: 2, outlineOffset: -2 },
      disabled: { opacity: 0.48 },
      actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      notice: { ...noticeFrame, ...noticeText },
      noticeFrame,
      noticeText,
      tileRow: { flexDirection: 'row', gap: 10, alignItems: 'stretch' },
      tileCell: { flex: 1, minWidth: 0 },
      actionTile: {
        flexGrow: 1, minHeight: 88, padding: 14, gap: 8, borderRadius: 14,
        backgroundColor: colors.surface, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth,
        alignItems: 'flex-start', justifyContent: 'center',
      },
      dangerButton: { backgroundColor: colors.errorSurface, borderWidth: 1, borderColor: colors.errorBorder },
      dangerButtonText: { color: colors.errorText },
      account: {
        paddingVertical: 4, gap: 12, flexDirection: 'row', alignItems: 'flex-start',
      },
      accountDetails: { flex: 1, minWidth: 0, gap: 4 },
      accountActions: { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 8 },
      name: { color: colors.text, fontSize: 19, lineHeight: 24, fontWeight: '700' },
      workspaceFrame: { flex: 1, minWidth: 0 },
      workspaceBody: { flex: 1, flexDirection: 'row' },
      workspaceHeader: {
        flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4,
        borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth,
      },
      headerText: { flex: 1, minWidth: 0, paddingVertical: 3, paddingEnd: 4 },
      workspaceTitle: { color: colors.text, fontSize: 18, lineHeight: 23, fontWeight: '700' },
      headerSubtitle: { color: colors.muted, fontSize: 12, lineHeight: 17 },
      iconButton: {
        minHeight: 48, minWidth: 48, padding: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 8,
      },
      paneContent: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24, gap: 12 },
      widePane: { width: '100%', maxWidth: 688, alignSelf: 'center' },
      chatThread: { maxWidth: 688, width: '100%', alignSelf: 'center', gap: 22 },
      chatEntry: { minWidth: 0, gap: 7 },
      chatOwnEntry: {
        alignSelf: 'flex-end', maxWidth: '94%', borderRadius: 12,
        backgroundColor: colors.secondary, paddingHorizontal: 14, paddingVertical: 10,
      },
      hiddenPane: { display: 'none' },
      scrim: { ...StyleSheet.absoluteFill, backgroundColor: '#0008' },
      drawer: {
        backgroundColor: colors.surface, width: '84%', maxWidth: 320, flex: 1,
        borderEndColor: colors.border, borderEndWidth: StyleSheet.hairlineWidth,
      },
      sidebar: {
        backgroundColor: colors.surface, borderEndColor: colors.border, borderEndWidth: StyleSheet.hairlineWidth,
      },
      splitList: {
        flexGrow: 0, flexShrink: 0, flexBasis: 'auto', minWidth: 0,
        borderEndColor: colors.border, borderEndWidth: StyleSheet.hairlineWidth,
      },
      emptyDetail: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24 },
      createPane: { width: '100%', maxWidth: 680, alignSelf: 'center' },
      drawerContent: { paddingHorizontal: 10, paddingVertical: 8, gap: 8 },
      drawerGroup: { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6, gap: 2 },
      navigationGroupLabel: { color: colors.muted, fontSize: 12, fontWeight: '600', paddingHorizontal: 12, paddingBottom: 4 },
      navigationRow: {
        minHeight: 48, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8,
        flexDirection: 'row', alignItems: 'center', gap: 10,
      },
      navigationTitle: { color: colors.text, fontSize: 15, fontWeight: '500', flex: 1 },
      navigationSelected: { backgroundColor: colors.secondary },
      navigationPressed: { backgroundColor: colors.secondary, opacity: 0.72 },
      rowGroup: { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
      issueGroupTitle: {
        color: colors.muted, fontSize: 13, lineHeight: 18, fontWeight: '700',
        paddingHorizontal: 8, paddingTop: 10, paddingBottom: 4,
      },
      listRow: {
        borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth,
        minHeight: 48, paddingHorizontal: 8, paddingVertical: 10, gap: 4, justifyContent: 'center',
      },
      selectedRow: { backgroundColor: colors.secondary, borderStartColor: colors.focus, borderStartWidth: 2, paddingStart: 6 },
      roomyRow: { paddingVertical: 12, paddingHorizontal: 10 },
      directoryCards: { gap: 8 },
      directoryCard: {
        flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 13,
        backgroundColor: colors.surface, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth, borderRadius: 14,
      },
      directoryIcon: {
        width: 36, height: 36, alignItems: 'center', justifyContent: 'center',
        borderRadius: 11, backgroundColor: colors.secondary,
      },
      directoryText: { flex: 1, minWidth: 0, gap: 3 },
      directoryDescription: { fontSize: 15, lineHeight: 22, color: colors.text },
      rowTitle: { color: colors.text, fontWeight: '600', fontSize: 16, lineHeight: 22 },
      rowMeta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
      attachmentRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
      attachmentName: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minHeight: 48, justifyContent: 'center', gap: 4 },
      attachmentStack: { alignItems: 'flex-start', gap: 4 },
      stackedAttachmentName: { alignSelf: 'stretch', minHeight: 48, justifyContent: 'center', gap: 4 },
      rowCaption: { color: colors.muted, fontSize: 13, lineHeight: 18 },
      authorLabel: { color: colors.text, fontSize: 14, lineHeight: 20, fontWeight: '600', flexShrink: 1 },
      discussionEntry: {
        borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth,
        paddingTop: 14, paddingBottom: 8, gap: 8, minWidth: 0,
      },
      replyEntry: {
        borderTopWidth: 0, borderStartWidth: 2, borderStartColor: colors.border,
        paddingStart: 12, paddingTop: 4,
      },
      positiveStatus: { color: colors.positive },
      activeStatus: { color: colors.focus },
      errorStatus: { color: colors.errorText },
      rowDetails: { backgroundColor: colors.surface, paddingHorizontal: 12, paddingVertical: 8, gap: 4 },
      readStatus: { gap: 2 },
      syncRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
      syncSummary: { flex: 1, minWidth: 0, gap: 2 },
      emptyState: { paddingVertical: 10 },
      searchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
      searchInput: { flexGrow: 1, flexShrink: 1, flexBasis: 145 },
      detailTitle: { color: colors.text, fontSize: 23, lineHeight: 30, fontWeight: '700' },
      detailSection: {
        borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 14, gap: 10,
      },
      detailSummary: { gap: 6 },
      detailBody: { marginTop: 8 },
      inboxEntry: { borderBottomColor: colors.border, borderBottomWidth: StyleSheet.hairlineWidth },
      inboxRow: { borderBottomWidth: 0, paddingVertical: 10 },
      inboxContent: { gap: 8, paddingHorizontal: 8, paddingBottom: 10 },
      confirmation: { backgroundColor: colors.surface, borderRadius: 9, padding: 12, gap: 8 },
    }),
  };
}

export const previewTheme = { light: makeTheme(light), dark: makeTheme(dark) };
