import { useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { validPeriod } from './administration';
import type { Period } from './administration';
import { colors } from './theme';

type Criteria<S extends string> = Period & { state: S };

export function ListFilters<S extends string>({ applied, initial, options, hint, prefix, disabled, apply, onToggle }: {
  applied: Criteria<S>; initial: Criteria<S>; options?: ReadonlyArray<readonly [S, string]>;
  hint: string; prefix: 'sales' | 'admin'; disabled: boolean;
  apply: (value: Criteria<S>) => void; onToggle?: (open: boolean) => void;
}) {
  const { fontScale } = useWindowDimensions();
  const [draft, setDraft] = useState<Criteria<S> | null>(null);
  const [invalid, setInvalid] = useState(false);
  const active = applied.from !== initial.from || applied.through !== initial.through || applied.state !== initial.state;
  const state = options?.find(([value]) => value === applied.state)?.[1];
  const date = (s: string) => s.split('-').reverse().join('/');
  const period = applied.from === applied.through ? date(applied.from) : date(applied.from) + ' – ' + date(applied.through);
  const toggle = (open: boolean) => {
    Keyboard.dismiss();
    setInvalid(false);
    setDraft(open ? applied : null);
    onToggle?.(open);
  };
  const commit = (next: Criteria<S>) => {
    if (!validPeriod(next)) { Keyboard.dismiss(); setInvalid(true); return; }
    toggle(false);
    apply(next);
  };
  return <View style={styles.box}>
    <Pressable accessibilityRole="button" testID="list-filters" accessibilityLabel="Filtros" accessibilityState={{ expanded: !!draft }}
      accessibilityValue={{ text: (active ? 'Activos. ' : '') + period + (state ? ', ' + state : '') }}
      style={styles.toggle} onPress={() => toggle(!draft)}>
      <View accessible={false} style={styles.icon}>{[18, 12, 6].map(width =>
        <View key={width} style={{ width, height: 2, backgroundColor: colors.primary }} />)}</View>
      <Text style={styles.link}>{active ? 'Filtros activos' : 'Filtros'}</Text>
      <Text style={styles.arrow}>{draft ? '▴' : '▾'}</Text>
    </Pressable>
    <Text style={styles.summary}>{period}{state ? ' · ' + state : ''}</Text>
    {draft && <View style={styles.fields}>
      <Text style={styles.label}>{hint} Ambos días incluidos, hora de Buenos Aires.</Text>
      <View style={styles.actions}>{(['from', 'through'] as const).map(key => {
        const name = key === 'from' ? 'Desde' : 'Hasta';
        return <View key={key} style={[styles.date, { flexBasis: Math.max(120, 110 * fontScale) }]}>
          <Text style={styles.label}>{name}</Text>
          <TextInput testID={prefix + '-' + key} accessibilityLabel={name + ' (AAAA-MM-DD)'} placeholder="AAAA-MM-DD"
            value={draft[key]} autoCorrect={false} maxLength={10} style={styles.input}
            onChangeText={text => { setInvalid(false); setDraft({ ...draft, [key]: text }); }} />
        </View>;
      })}</View>
      {options && <><Text style={styles.label}>Estado</Text><View style={styles.actions}>{options.map(([value, title]) =>
        <Pressable key={title} accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ selected: value === draft.state }}
          style={[styles.choice, value === draft.state && styles.selected]} onPress={() => setDraft({ ...draft, state: value })}>
          <Text style={styles.link}>{title}</Text>
        </Pressable>)}</View></>}
      {invalid && <Text accessibilityLiveRegion="assertive" style={styles.error}>Ingresá fechas reales en formato AAAA-MM-DD, con inicio anterior o igual al fin.</Text>}
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel="Aplicar filtros" disabled={disabled} onPress={() => commit(draft)}
          style={[styles.apply, disabled && styles.disabled]}><Text style={styles.white}>Aplicar</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Limpiar filtros" disabled={disabled} onPress={() => commit(initial)}
          style={[styles.choice, disabled && styles.disabled]}><Text style={styles.link}>Limpiar</Text></Pressable>
      </View>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  box: { backgroundColor: colors.paper, paddingHorizontal: 12, paddingBottom: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border },
  toggle: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 9 },
  icon: { alignItems: 'center', gap: 3 },
  link: { fontSize: 15, fontWeight: '600', color: colors.primary, flexShrink: 1 },
  arrow: { fontSize: 18, color: colors.primary, marginLeft: 'auto' },
  summary: { color: colors.ink, fontSize: 14 },
  fields: { gap: 10, marginTop: 12 },
  label: { fontSize: 14, color: colors.muted },
  date: { flexGrow: 1, gap: 4 },
  input: { minHeight: 48, paddingHorizontal: 8, borderRadius: 6, borderWidth: 1, borderColor: colors.input, color: colors.ink, fontSize: 16 },
  actions: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  choice: { justifyContent: 'center', minHeight: 48, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border },
  selected: { backgroundColor: colors.tint, borderColor: colors.primary },
  apply: { borderRadius: 8, backgroundColor: colors.primary, minHeight: 48, paddingHorizontal: 18, justifyContent: 'center' },
  white: { fontSize: 16, color: colors.paper, fontWeight: '600' },
  error: { fontSize: 15, color: colors.error },
  disabled: { opacity: 0.5 },
});
