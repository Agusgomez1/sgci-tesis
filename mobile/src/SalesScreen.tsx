import { paymentLabel, externalStatusLabel, monitoringLabel } from '../../backend/src/shared/payments.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import type { User } from './api';
import type { SessionStore } from './session';
import { displayPrice } from './products';
import { createSalesApi, displaySaleDate, registrationDay, SalesStore, validFilter } from './sales';
import type { SaleFilter, SaleLine, SaleSummary } from './sales';

function Button({ title, label = title, onPress, disabled = false, selected = false }: { title: string; label?: string; onPress: () => void; disabled?: boolean; selected?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled, selected }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.button, selected && styles.selected, (pressed || disabled) && styles.dim]}>
    <Text style={[styles.buttonText, selected && styles.selectedText]}>{title}</Text>
  </Pressable>;
}
function Summary({ sale }: { sale: SaleSummary }) {
  return <>
    <Text selectable style={styles.reference}>Venta {sale.id}</Text>
    <Text style={styles.state}>{sale.state}</Text>
    <Text style={styles.price}>{displayPrice(sale.total)}</Text>
    <Text style={styles.copy}>Responsable: {sale.responsible.displayName} ({sale.responsible.username})</Text>
    <Text style={styles.copy}>Registrada: {displaySaleDate(sale.createdAt)}</Text>
    <Text style={styles.copy}>{sale.payment ? `${paymentLabel(sale.payment)} · ${sale.payment.state}` : 'Sin pago registrado'}</Text>
  </>;
}
const blockers = { PRODUCT_INACTIVE: 'Producto inactivo', INSUFFICIENT_STOCK: 'Stock insuficiente', CONSOLIDATION_FAILED: 'No se pudo completar la confirmación' };
export function SalesScreen({ session, user, base, onBack }: { session: SessionStore; user: User; base: string; onBack: () => void }) {
  const [filter, setFilter] = useState<SaleFilter>(() => ({ from: registrationDay(), through: registrationDay(), state: '' }));
  const [appliedFilter, setAppliedFilter] = useState(filter);
  const [inputError, setInputError] = useState('');
  const [store] = useState(() => {
    const api = createSalesApi(base);
    return new SalesStore(query => session.read(token => api(token, query)), filter);
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const list = useRef<FlatList<SaleSummary | SaleLine>>(null);
  useEffect(() => { void store.load(); return store.dispose; }, [store]);
  useEffect(() => { list.current?.scrollToOffset({ offset: 0, animated: false }); }, [state.query]);
  const ready = state.kind === 'ready' ? state.data : null;
  const page = ready?.kind === 'page' ? ready : null;
  const sale = ready?.kind === 'sale' ? ready.sale : null;
  const loading = state.kind === 'loading';
  const apply = () => {
    Keyboard.dismiss();
    if (!validFilter(filter)) { setInputError('Ingresá fechas reales en formato AAAA-MM-DD, con inicio anterior o igual al fin.'); return; }
    setInputError(''); setAppliedFilter({ ...filter }); void store.load({ kind: 'list', filter: { ...filter }, after: null });
  };
  const backList = () => { setFilter(appliedFilter); setInputError(''); void store.load({ kind: 'list', filter: appliedFilter, after: null }); };
  return <SafeAreaView style={styles.safe}>
    <StatusBar style="dark" />
    <FlatList ref={list} data={page?.sales ?? sale?.items ?? []} keyExtractor={item => 'productId' in item ? item.productId : item.id}
      contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={styles.stack}>
        <Button title="Volver a mi cuenta" onPress={onBack} />
        <Text style={styles.eyebrow}>SGCI · CONSULTAS</Text>
        <Text accessibilityRole="header" style={styles.heading}>{state.query.kind === 'detail' ? 'Detalle de venta' : 'Ventas'}</Text>
        <Text style={styles.copy}>{user.role === 'ADMINISTRADOR' ? 'Administrador' : 'Cajero'} · Ventas de todos los responsables. Solo consulta.</Text>
        {state.query.kind === 'list' ? <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.name}>Filtrar ventas</Text>
          <Text style={styles.copy}>Fecha de registro, incluidos ambos días. Horario de Buenos Aires.</Text>
          <Text style={styles.label}>Desde (AAAA-MM-DD)</Text>
          <TextInput testID="sales-from" accessibilityLabel="Desde (AAAA-MM-DD)" value={filter.from} onChangeText={from => { setFilter({ ...filter, from }); setInputError(''); }}
            autoCorrect={false} maxLength={10} style={styles.input} />
          <Text style={styles.label}>Hasta (AAAA-MM-DD)</Text>
          <TextInput testID="sales-through" accessibilityLabel="Hasta (AAAA-MM-DD)" value={filter.through} onChangeText={through => { setFilter({ ...filter, through }); setInputError(''); }}
            autoCorrect={false} maxLength={10} style={styles.input} />
          <Text style={styles.label}>Estado</Text>
          <View style={styles.actions}>{([['', 'Todas'], ['PENDIENTE', 'Pendientes'], ['CONFIRMADA', 'Confirmadas'], ['CANCELADA', 'Canceladas'], ['ANULADA', 'Anuladas']] as const)
            .map(([value, title]) => <Button key={title} title={title} selected={filter.state === value} onPress={() => setFilter({ ...filter, state: value })} />)}</View>
          {inputError && <Text accessibilityLiveRegion="assertive" style={styles.notice}>{inputError}</Text>}
          <Button title="Aplicar filtros" disabled={loading} onPress={apply} />
          <Text style={styles.copy}>Período consultado: {state.query.filter.from} a {state.query.filter.through}. Estado: {state.query.filter.state || 'TODOS'}.</Text>
        </View> : <Button title="Volver al listado" onPress={backList} />}
        <Button title="Actualizar consulta" disabled={loading} onPress={() => { void store.refresh(); }} />
        <Text style={styles.copy}>Actualizar vuelve a la primera página. Las fechas se muestran en horario de Buenos Aires.</Text>
        {loading && <Text accessibilityLiveRegion="polite" style={styles.notice}>Consultando al servidor…</Text>}
        {state.kind === 'error' && <View style={styles.notice}><Text accessibilityLiveRegion="assertive" style={styles.copy}>{state.message}</Text>
          <Text style={styles.copy}>Lectura no actualizada. No se muestran datos anteriores.</Text></View>}
        {state.kind === 'ready' && <Text accessibilityLiveRegion="polite" style={styles.copy}>Consultado a las {state.readAt}. Volvé a actualizar para ver cambios.</Text>}
        {page?.next && <Button title="Página siguiente de ventas" onPress={() => { if (state.query.kind === 'list') void store.load({ ...state.query, after: page.next }); }} />}
        {state.query.kind === 'list' && state.query.after && <Button title="Primera página de ventas" onPress={() => { void store.refresh(); }} />}
        {page?.sales.length === 0 && <Text style={styles.notice}>No hay ventas para el período y estado consultados en esta página.</Text>}
        {sale && <>
          <View style={styles.card}>
            <Summary sale={sale} />
            <Text style={styles.copy}>Detalle revisado: {displaySaleDate(sale.reviewedAt)}</Text>
            <Text style={styles.copy}>{sale.fixedAt ? `Detalle fijado: ${displaySaleDate(sale.fixedAt)}` : 'Detalle pendiente de fijar al iniciar el cobro.'}</Text>
            <Text style={styles.copy}>{sale.confirmedAt ? `Confirmada: ${displaySaleDate(sale.confirmedAt)}` : 'Sin confirmación comercial.'}</Text>
          </View>
          <View style={styles.card}>
            <Text accessibilityRole="header" style={styles.name}>Cobro</Text>
            {sale.payment ? <>
              <Text style={styles.copy}>{paymentLabel(sale.payment)} · {sale.payment.state}</Text><Text style={styles.price}>{displayPrice(sale.payment.amount)}</Text>
              <Text selectable style={styles.reference}>Pago {sale.payment.id}</Text>
              <Text style={styles.copy}>Registrado: {displaySaleDate(sale.payment.createdAt)}</Text>
              <Text style={styles.copy}>Responsable del cobro: {sale.payment.responsible.displayName} ({sale.payment.responsible.username})</Text>
              <Text style={styles.copy}>{sale.payment.receivedAt ? `${sale.payment.method === 'EFECTIVO' ? 'Recepción declarada' : 'Aprobación verificada'}: ${displaySaleDate(sale.payment.receivedAt)}` : sale.payment.method === 'EFECTIVO' ? 'Sin recepción de efectivo declarada.' : 'Sin aprobación externa acreditada.'}</Text>
            </> : <Text style={styles.copy}>No hay pago registrado.</Text>}
            {sale.payment?.external && <>
              <Text style={styles.copy}>{externalStatusLabel(sale.payment.external.status)}</Text>
              {!!sale.payment.external.monitoring && <Text style={styles.copy}>{monitoringLabel(sale.payment.external.monitoring)}</Text>}
              <Text style={styles.copy}>Última comprobación con el proveedor: {sale.payment.external.lastCheckedAt ? displaySaleDate(sale.payment.external.lastCheckedAt) : 'Sin comprobación acreditada.'}</Text>
              <Text style={styles.copy}>{sale.payment.external.resourceOccupied ? 'Recurso ocupado por esta operación.' : 'Recurso liberado con evidencia.'} Consultar solo lee SGCI.</Text>
              {sale.payment.external.requiresAdministrator && <Text style={styles.notice}>Requiere revisión administrativa: aprobación tardía contradictoria. No vuelvas a cobrar.</Text>}
            </>}
            {sale.state === 'PENDIENTE' && sale.payment?.state === 'APROBADO' && <Text style={styles.notice}>El pago está aprobado y la venta sigue pendiente. Consultar no confirma la venta.</Text>}
            {sale.consolidation.requiresAdministrator && <>
              <Text style={styles.notice}>Requiere atención administrativa en Web. {blockers[sale.consolidation.reason!]}.</Text>
              <Text style={styles.copy}>Impedimento registrado: {displaySaleDate(sale.consolidation.blockedAt!)}</Text>
            </>}
          </View>
          {sale.refund && <View style={styles.card}><Text accessibilityRole="header" style={styles.name}>Devolución registrada</Text>
            <Text style={styles.copy}>{sale.payment && paymentLabel(sale.payment)} · {displayPrice(sale.refund.amount)} · Total</Text>
            <Text style={styles.copy}>Fecha: {sale.refund.refundedOn} · {sale.refund.reason}</Text>
            <Text style={styles.copy}>Registrada por: {sale.refund.responsible.displayName}</Text>
            <Text style={styles.copy}>{sale.refund.receiptReference ? `Constancia: ${sale.refund.receiptReference}` : sale.refund.missingReceiptReason ? `Sin constancia: ${sale.refund.missingReceiptReason}` : 'Declaración administrativa conservada.'}</Text>
            <Text style={styles.notice}>Devolución ya realizada fuera de SGCI. Este registro no mueve dinero ni stock.</Text>
          </View>}
          <View style={styles.card}><Text accessibilityRole="header" style={styles.name}>Facturación</Text>
            <Text style={styles.copy}>{sale.fiscalObligation === 'PENDIENTE' ? 'Obligación fiscal pendiente.' : 'Sin obligación fiscal registrada.'}</Text>
            <Text style={styles.copy}>Sin comprobante almacenado.</Text>
          </View>
          {sale.resolution && <View style={styles.card}>
            <Text accessibilityRole="header" style={styles.name}>{sale.resolution.kind === 'CANCELACION' ? 'Cancelación registrada' : 'Confirmación administrativa'}</Text>
            <Text style={styles.copy}>{displaySaleDate(sale.resolution.at)}</Text>
            <Text style={styles.copy}>Realizada por: {sale.resolution.responsible.displayName} ({sale.resolution.responsible.username})</Text>
            {sale.resolution.noCashReceived && <Text style={styles.copy}>Se declaró no haber recibido efectivo ni tener incertidumbre sobre el cobro.</Text>}
            {sale.resolution.previousBlocker && <Text style={styles.copy}>Impedimento anterior: {blockers[sale.resolution.previousBlocker]} ({displaySaleDate(sale.resolution.previousBlockedAt!)}).</Text>}
          </View>}
          <Text accessibilityRole="header" style={styles.name}>Productos · {sale.itemCount} en total</Text>
          <Text style={styles.copy}>Cantidades e importes históricos. Precio final con IVA incluido.</Text>
          {sale.next && <Button title="Página siguiente de productos" onPress={() => { void store.load({ kind: 'detail', id: sale.id, after: sale.next, revisionId: sale.revisionId }); }} />}
          {state.query.kind === 'detail' && state.query.after && <Button title="Primeros productos" onPress={() => { void store.refresh(); }} />}
        </>}
      </View>}
      renderItem={({ item }) => 'productId' in item ? <View style={styles.card}>
        <Text style={styles.name}>{item.name}</Text><Text selectable style={styles.copy}>Código: {item.code}</Text>
        <Text style={styles.copy}>{item.description || 'Sin descripción.'}</Text><Text style={styles.copy}>Cantidad: {item.quantity}</Text>
        <Text style={styles.copy}>Precio unitario: {displayPrice(item.unitPrice)}</Text><Text style={styles.price}>Subtotal: {displayPrice(item.subtotal)}</Text>
      </View> : <View style={styles.card}>
        <Summary sale={item} />
        <Button title="Ver detalle" label={`Ver venta ${item.id}`} onPress={() => { void store.load({ kind: 'detail', id: item.id, after: null, revisionId: null }); }} />
      </View>}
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
