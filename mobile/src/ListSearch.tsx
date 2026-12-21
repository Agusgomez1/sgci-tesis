import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { colors } from './theme';
import { validSearch } from './list-search';
import type { Cursor, TableMeta } from './list-search';

export function useListSearch(load: (q: string, after: Cursor) => void, clear: () => void) {
  const [q, setQ] = useState('');
  const [pages, setPages] = useState<Cursor[]>([null]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const cancel = () => {
    clearTimeout(timer.current);
    clear(); // Invalidate the in-flight read before waiting for the next keystroke.
    setPages([null]);
  };
  const change = (text: string) => {
    cancel();
    setQ(text);
    if (!validSearch(text)) return;
    if (!text) load('', null);
    else timer.current = setTimeout(() => load(text.trim(), null), 150);
  };
  const visit = (history: Cursor[]) => {
    Keyboard.dismiss();
    setPages(history);
    load(q.trim(), history.at(-1) ?? null);
  };
  return {
    q, change, cancel, after: pages.at(-1) ?? null, page: pages.length,
    first: () => visit([null]), previous: () => visit(pages.slice(0, -1)),
    next: (cursor: string) => visit([...pages, cursor]),
  };
}

type Search = ReturnType<typeof useListSearch>;
function Action({ title, label, press }: { title: string; label?: string; press: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label ?? title} onPress={press}
    style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
    <Text style={styles.link}>{title}</Text>
  </Pressable>;
}

export function SearchBox({ search, label, hint, reveal }: {
  search: Search; label: string; hint: string; reveal: (offset: number) => void;
}) {
  const top = useRef(0);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    const keyboard = Keyboard.addListener('keyboardDidShow', () => {
      if (input.current?.isFocused()) reveal(top.current);
    });
    return () => keyboard.remove();
  }, [reveal]);
  return <View onLayout={event => { top.current = event.nativeEvent.layout.y; }}>
    <Text accessible={false} style={styles.label}>{label}</Text>
    <View style={styles.inputRow}>
      <TextInput ref={input} style={styles.input} testID="list-query" onFocus={() => reveal(top.current)}
        accessibilityLabel={label} accessibilityHint={hint}
        value={search.q} onChangeText={search.change} autoCapitalize="none" autoCorrect={false}
        returnKeyType="search" onSubmitEditing={Keyboard.dismiss} />
      {!!search.q && <Action title="Borrar" label="Borrar búsqueda" press={() => search.change('')} />}
    </View>
    <Text style={styles.hint}>{hint}</Text>
    {!validSearch(search.q) && <Text accessibilityLiveRegion="assertive" style={styles.error}>Usá hasta 120 caracteres de texto.</Text>}
  </View>;
}

export function Results({ search, meta, length, next, expenses = false }: {
  search: Search; meta: TableMeta; length: number; next: Cursor; expenses?: boolean;
}) {
  const suffix = expenses ? ' de gastos' : '';
  const start = BigInt(meta.offset);
  return <View>
    <Text accessibilityLiveRegion="polite" style={styles.label}>
      {length ? `Mostrando ${start + 1n}–${start + BigInt(length)} de ${meta.total} resultado${meta.total === '1' ? '' : 's'}` : 'Sin resultados'}
    </Text>
    <View style={styles.navigation}>
      {search.page > 1 && <Action title="Primera" label={'Primera página' + suffix} press={search.first} />}
      {search.page > 2 && <Action title="Anterior" label={'Página anterior' + suffix} press={search.previous} />}
      {next && <Action title="Siguiente" label={'Página siguiente' + suffix} press={() => search.next(next)} />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  label: { fontSize: 15, fontWeight: '600', color: colors.ink },
  hint: { color: colors.muted, fontSize: 13, lineHeight: 18 },
  inputRow: { flexDirection: 'row', alignItems: 'center', marginVertical: 6, gap: 6 },
  input: { flex: 1, borderRadius: 8, borderWidth: 1, borderColor: colors.input, color: colors.ink,
    fontSize: 16, backgroundColor: colors.paper, minHeight: 48, paddingHorizontal: 12 },
  action: { minHeight: 48, minWidth: 48, paddingHorizontal: 9, justifyContent: 'center', borderRadius: 8 },
  navigation: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  pressed: { backgroundColor: colors.tint },
  link: { color: colors.primary, fontSize: 15, fontWeight: '600' },
  error: { color: colors.error, fontSize: 14 },
});
