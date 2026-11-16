import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type { SessionStore } from './session';
import { displayPrice } from './products';
import { displaySaleDate, registrationDay } from './sales';
import { AdministrationStore, createAdministrationApi, validPeriod } from './administration';
import type { Expense, ExpenseFilter } from './administration';

function Button({ title, label = title, onPress, disabled = false, selected = false }: {
  title: string; label?: string; onPress: () => void; disabled?: boolean; selected?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.button, selected && styles.selected, (pressed || disabled) && styles.dim]}>
    <Text style={[styles.buttonText, selected && styles.selectedText]}>{title}</Text>
  </Pressable>;
}
function ExpenseInfo({ expense }: { expense: Expense }) {
  return <><Text style={styles.name}>{expense.concept}</Text><Text style={styles.state}>{expense.state}</Text>
    <Text style={styles.price}>{displayPrice(expense.amount)}</Text><Text style={styles.copy}>Fecha del gasto: {expense.spentOn}</Text>
    <Text style={styles.copy}>Responsable: {expense.responsible.displayName} ({expense.responsible.username})</Text></>;
}
export function AdministrationScreen({ session, base, mode, onBack, onLowStock }: {
  session: SessionStore; base: string; mode: 'expenses' | 'summary'; onBack: () => void; onLowStock: () => void;
}) {
  const [filter, setFilter] = useState<ExpenseFilter>(() => { const today = registrationDay(); return { from: today.slice(0, 8) + '01', through: today, state: '' }; });
  const [applied, setApplied] = useState(filter);
  const [inputError, setInputError] = useState('');
  const [dirty, setDirty] = useState(false);
  const [store] = useState(() => {
    const api = createAdministrationApi(base);
    return new AdministrationStore(query => session.read(token => api(token, query)), mode === 'summary'
      ? { kind: 'summary', period: { from: filter.from, through: filter.through } } : { kind: 'expenses', filter, after: null });
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const list = useRef<FlatList<Expense>>(null);
  useEffect(() => { void store.load(); return store.dispose; }, [store]);
  useEffect(() => { list.current?.scrollToOffset({ offset: 0, animated: false }); }, [state.query]);
  const data = state.kind === 'ready' ? state.data : null;
  const page = data?.kind === 'expenses' ? data : null;
  const expense = data?.kind === 'expense' ? data.expense : null;
  const summary = data?.kind === 'summary' ? data.summary : null;
  const detail = state.query.kind === 'expense';
  const loading = state.kind === 'loading';
  const edit = (value: Partial<ExpenseFilter>) => { setFilter({ ...filter, ...value }); setInputError(''); setDirty(true); store.clear(); };
  const apply = () => {
    Keyboard.dismiss();
    if (!validPeriod(filter)) { setInputError('Ingresá fechas reales en formato AAAA-MM-DD, con inicio anterior o igual al fin.'); return; }
    setDirty(false); setInputError(''); setApplied({ ...filter });
    void store.load(mode === 'summary' ? { kind: 'summary', period: { from: filter.from, through: filter.through } } : { kind: 'expenses', filter: { ...filter }, after: null });
  };
  return <SafeAreaView style={styles.safe}>
    <StatusBar style="dark" />
    <FlatList ref={list} data={page?.expenses ?? []} keyExtractor={item => item.id} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={styles.stack}>
        <Button title="Volver a mi cuenta" onPress={onBack} />
        <Text style={styles.eyebrow}>SGCI · ADMINISTRACIÓN</Text>
        <Text accessibilityRole="header" style={styles.heading}>{mode === 'summary' ? 'Resumen comercial' : detail ? 'Detalle de gasto' : 'Gastos'}</Text>
        <Text style={styles.copy}>Solo consulta. Administrador.</Text>
        {mode === 'summary' && <><Button title="Consultar bajo stock actual" onPress={onLowStock} />
          <Text style={styles.copy}>El bajo stock refleja la disponibilidad actual; no depende del período del resumen.</Text></>}
        {!detail ? <View style={styles.card}>
          <Text style={styles.copy}>{mode === 'summary' ? 'Ventas por fecha de confirmación y gastos por fecha del gasto.' : 'Fecha del gasto.'} Ambos días incluidos, horario de Buenos Aires.</Text>
          <Text style={styles.label}>Desde (AAAA-MM-DD)</Text>
          <TextInput testID="admin-from" accessibilityLabel="Desde (AAAA-MM-DD)" value={filter.from} onChangeText={from => edit({ from })} autoCorrect={false} maxLength={10} style={styles.input} />
          <Text style={styles.label}>Hasta (AAAA-MM-DD)</Text>
          <TextInput testID="admin-through" accessibilityLabel="Hasta (AAAA-MM-DD)" value={filter.through} onChangeText={through => edit({ through })} autoCorrect={false} maxLength={10} style={styles.input} />
          {mode === 'expenses' && <View style={styles.actions}>{([['', 'Todos'], ['VIGENTE', 'Vigentes'], ['BAJA', 'Bajas']] as const)
            .map(([value, title]) => <Button key={title} title={title} selected={filter.state === value} onPress={() => edit({ state: value })} />)}</View>}
          {!!inputError && <Text accessibilityLiveRegion="assertive" style={styles.notice}>{inputError}</Text>}
          <Button title="Aplicar filtros" disabled={loading} onPress={apply} />
          {dirty ? <Text style={styles.copy}>Aplicá los filtros para consultar.</Text> : <Text style={styles.copy}>Período consultado: {applied.from} a {applied.through}.{mode === 'expenses' ? ` Estado: ${applied.state || 'TODOS'}.` : ''}</Text>}
        </View> : <Button title="Volver al listado" onPress={() => { void store.load({ kind: 'expenses', filter: applied, after: null }); }} />}
        <Button title="Actualizar consulta" disabled={loading || dirty} onPress={() => { void store.refresh(); }} />
        {mode === 'expenses' && <Text style={styles.copy}>Actualizar el listado vuelve a la primera página.</Text>}
        {loading && <Text accessibilityLiveRegion="polite" style={styles.notice}>Consultando al servidor…</Text>}
        {state.kind === 'error' && <View style={styles.notice}><Text accessibilityLiveRegion="assertive" style={styles.copy}>{state.message}</Text>
          <Text style={styles.copy}>Lectura no actualizada. No se muestran datos anteriores.</Text></View>}
        {state.kind === 'ready' && <Text accessibilityLiveRegion="polite" style={styles.copy}>Consultado a las {state.readAt}. Volvé a actualizar para ver cambios.</Text>}
        {page?.next && <Button title="Página siguiente de gastos" onPress={() => { void store.load({ kind: 'expenses', filter: applied, after: page.next }); }} />}
        {state.query.kind === 'expenses' && state.query.after && !dirty && <Button title="Primera página de gastos" onPress={() => { void store.refresh(); }} />}
        {page?.expenses.length === 0 && <Text style={styles.notice}>No hay gastos para el período y estado consultados en esta página.</Text>}
        {expense && <View style={styles.card}>
          <ExpenseInfo expense={expense} /><Text selectable style={styles.reference}>Gasto {expense.id}</Text>
          <Text style={styles.copy}>Registrado: {displaySaleDate(expense.registeredAt)}</Text>
          {expense.void && <><Text style={styles.copy}>Dado de baja: {displaySaleDate(expense.void.registeredAt)}</Text>
            <Text style={styles.copy}>Baja realizada por: {expense.void.responsible.displayName} ({expense.void.responsible.username})</Text></>}
        </View>}
        {summary && <View style={styles.card}>
          <Text style={styles.name}>Ventas confirmadas: {summary.salesCount}</Text>
          <Text style={styles.copy}>Total vendido</Text><Text style={styles.price}>{displayPrice(summary.salesTotal)}</Text>
          <Text style={styles.copy}>Gastos vigentes</Text><Text style={styles.price}>{displayPrice(summary.expensesTotal)}</Text>
          <Text style={styles.copy}>Diferencia ventas menos gastos</Text><Text style={styles.price}>{displayPrice(summary.difference)}</Text>
          <Text style={styles.copy}>Esta diferencia no representa ganancia contable.</Text>
          <Text style={styles.copy}>Solo ventas que siguen confirmadas y gastos vigentes. Excluye ventas pendientes, canceladas o anuladas y gastos dados de baja.</Text>
        </View>}
      </View>}
      renderItem={({ item }) => <View style={styles.card}><ExpenseInfo expense={item} />
        <Button title="Ver detalle" label={`Ver gasto ${item.id}`} onPress={() => { void store.load({ kind: 'expense', id: item.id }); }} /></View>}
      ListFooterComponent={<Text style={styles.footer}>Proyecto académico · En desarrollo</Text>} />
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f6f5' }, page: { padding: 24, gap: 16 }, stack: { gap: 14 },
  eyebrow: { fontSize: 11, letterSpacing: 1.8, color: '#466d62', fontWeight: '700' },
  heading: { fontSize: 30, fontWeight: '600', color: '#223b3a' }, copy: { color: '#596d67', fontSize: 15, lineHeight: 23 },
  name: { color: '#223b3a', fontSize: 21, fontWeight: '600' }, price: { color: '#226d60', fontSize: 20, fontWeight: '600' },
  reference: { color: '#596d67', fontSize: 13, lineHeight: 20 }, state: { color: '#223b3a', fontSize: 17, fontWeight: '700' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, label: { fontSize: 14, fontWeight: '600', color: '#223b3a' },
  input: { minHeight: 48, borderWidth: 1, borderColor: '#8da49b', borderRadius: 6, padding: 12, color: '#223b3a', fontSize: 16 },
  card: { borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: '#dce5df', padding: 20, gap: 12 },
  button: { minHeight: 48, borderRadius: 8, padding: 13, borderWidth: 1, borderColor: '#226d60', backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#226d60', fontSize: 16, fontWeight: '600' }, selected: { backgroundColor: '#226d60' }, selectedText: { color: '#fff' }, dim: { opacity: 0.5 },
  notice: { color: '#43574d', backgroundColor: '#eaf0e2', padding: 12, borderRadius: 6, fontSize: 15, lineHeight: 23 },
  footer: { fontSize: 12, color: '#66796f', textAlign: 'center', paddingVertical: 20 },
});
