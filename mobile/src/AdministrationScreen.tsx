import { ListFilters } from './ListFilters';
import { CommercialRow, ListHeader } from './CommercialList';
import { SearchBox, Results, useListSearch } from './ListSearch';
import { validSearch } from './list-search';
import { colors } from './theme';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from 'react-native';
import type { SessionStore } from './session';
import { displayPrice } from './products';
import { displaySaleDate, registrationDay } from './sales';
import { AdministrationStore, createAdministrationApi } from './administration';
import type { Expense, ExpenseFilter } from './administration';

function Button({ title, onPress, disabled = false }: {
  title: string; onPress: () => void; disabled?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.button, (pressed || disabled) && styles.dim]}>
    <Text style={styles.buttonText}>{title}</Text>
  </Pressable>;
}
function ExpenseInfo({ expense }: { expense: Expense }) {
  return <><Text style={styles.name}>{expense.concept}</Text><Text style={[styles.state, { color: expense.state === 'VIGENTE' ? colors.success : colors.warning }]}>{expense.state}</Text>
    <Text style={styles.price}>{displayPrice(expense.amount)}</Text><Text style={styles.copy}>Fecha del gasto: {expense.spentOn}</Text>
    <Text style={styles.copy}>Responsable: {expense.responsible.displayName} ({expense.responsible.username})</Text></>;
}
export function AdministrationScreen({ session, base, mode, onBack, onLowStock }: {
  session: SessionStore; base: string; mode: 'expenses' | 'summary'; onBack: () => void; onLowStock: () => void;
}) {
  const [filter] = useState<ExpenseFilter>(() => { const today = registrationDay(); return { from: today.slice(0, 8) + '01', through: today, state: '' }; });
  const [applied, setApplied] = useState(filter);
  const [editing, setEditing] = useState(false);
  const [store] = useState(() => {
    const api = createAdministrationApi(base);
    return new AdministrationStore(query => session.read(token => api(token, query)), mode === 'summary'
      ? { kind: 'summary', period: { from: filter.from, through: filter.through } } : { kind: 'expenses', filter, after: null, q: '' });
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const search = useListSearch((q, after) => {
    void store.load({ kind: 'expenses', filter: applied, after, q });
  }, store.clear);
  const list = useRef<FlatList<Expense>>(null);
  useEffect(() => { void store.load(); return store.dispose; }, [store]);
  const showingDetail = state.query.kind === 'expense';
  useEffect(() => { list.current?.scrollToOffset({ offset: 0, animated: false }); }, [showingDetail]);
  const data = !editing && state.kind === 'ready' ? state.data : null;
  const page = data?.kind === 'expenses' ? data : null;
  const expense = data?.kind === 'expense' ? data.expense : null;
  const summary = data?.kind === 'summary' ? data.summary : null;

  const loading = state.kind === 'loading';
  const apply = (next: ExpenseFilter) => {
    search.cancel();
    setApplied(next);
    void store.load(mode === 'summary' ? { kind: 'summary', period: { from: next.from, through: next.through } }
      : { kind: 'expenses', filter: next, after: null, q: search.q.trim() });
  };
  return <KeyboardAvoidingView style={styles.safe} behavior="height">
    <FlatList ref={list} data={page?.expenses ?? []} keyExtractor={item => item.id} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={styles.stack}>
        <ListHeader title={mode === 'summary' ? 'Resumen comercial' : showingDetail ? 'Detalle de gasto' : 'Gastos'} onBack={onBack} disabled={loading || editing || state.kind === 'idle'} refresh={() => {
          if (state.query.kind === 'expenses') search.first();
          else void store.refresh();
        }} />
        {mode === 'expenses' && !showingDetail && <SearchBox search={search} reveal={offset => list.current?.scrollToOffset({ offset, animated: false })}
          label="Buscar gastos" hint="Concepto, nombre o usuario del responsable" />}
        {!showingDetail ? <ListFilters prefix="admin" applied={applied} initial={filter}
          hint={mode === 'summary' ? 'Confirmación de ventas y fecha del gasto.' : 'Fecha del gasto.'}
          disabled={loading || !validSearch(search.q)} apply={apply} onToggle={setEditing}
          {...(mode === 'expenses' && { options: [['', 'Todos'], ['VIGENTE', 'Vigentes'], ['BAJA', 'Bajas']] as const })} />
          : <Button title="Volver al listado" onPress={() => { void store.load({ kind: 'expenses', filter: applied, after: search.after, q: search.q.trim() }); }} />}
        {mode === 'summary' && !editing && <Button title="Consultar bajo stock actual" onPress={onLowStock} />}
        {loading && <Text accessibilityLiveRegion="polite" style={styles.notice}>Consultando al servidor…</Text>}
        {state.kind === 'error' && <View style={styles.notice}><Text accessibilityLiveRegion="assertive" style={{ color: colors.error }}>{state.message}</Text>
          <Text style={styles.copy}>Lectura no actualizada. No se muestran datos anteriores.</Text></View>}
        {state.kind === 'ready' && <Text accessibilityLiveRegion="polite" style={styles.copy}>Consultado a las {state.readAt}.</Text>}
        {page?.meta && <Results search={search} meta={page.meta} length={page.expenses.length} next={page.next} expenses />}
        {page?.expenses.length === 0 && <Text style={styles.notice}>No hay gastos para el período y estado consultados en esta página.</Text>}
        {expense && <View style={styles.card}>
          <ExpenseInfo expense={expense} /><Text selectable style={styles.reference}>Gasto {expense.id}</Text>
          <Text selectable style={styles.copy}>Observaciones: {expense.observations ?? 'Sin observaciones'}</Text>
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
      renderItem={({ item }) => <CommercialRow testID={`Ver gasto ${item.id}`} title={item.concept} amount={displayPrice(item.amount)}
        description={`${item.spentOn} · ${item.state} · ${item.responsible.displayName}`}
        onPress={() => { void store.load({ kind: 'expense', id: item.id }); }} />}
      />
  </KeyboardAvoidingView>;
}
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.canvas }, page: { paddingHorizontal: 16, paddingBottom: 24, gap: 7 }, stack: { gap: 10 },
  copy: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  name: { color: colors.ink, fontSize: 21, fontWeight: '600' }, price: { color: colors.primary, fontSize: 20, fontWeight: '600' },
  reference: { color: colors.muted, fontSize: 13, lineHeight: 20 }, state: { color: colors.ink, fontSize: 17, fontWeight: '700' },
  card: { borderRadius: 12, backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 12 },
  button: { minHeight: 48, borderRadius: 8, padding: 11, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.paper, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.primary, fontSize: 16, fontWeight: '600' }, dim: { opacity: 0.5 },
  notice: { color: colors.navy, backgroundColor: colors.tint, padding: 12, borderRadius: 6, fontSize: 15, lineHeight: 23 },
});
