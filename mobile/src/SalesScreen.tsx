import { ListFilters } from './ListFilters';
import { CommercialRow, ListHeader } from './CommercialList';
import { colors } from './theme';
import {assistedOrigin,validExternalHistory,validAssistedSale} from '../../backend/src/shared/assisted-fiscal.ts';
import {validDocuments,validLines} from '../../backend/src/shared/fiscal-history.ts';
import {FiscalPage} from './FiscalPage';
import { paymentLabel, externalStatusLabel, monitoringLabel } from '../../backend/src/shared/payments.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import type { User } from './api';
import type { SessionStore } from './session';
import { displayPrice } from './products';
import { createSalesApi, displaySaleDate, registrationDay, SalesStore } from './sales';
import type { SaleFilter, SaleLine, SaleSummary } from './sales';

function Button({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean; }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.button, (pressed || disabled) && styles.dim]}>
    <Text style={styles.buttonText}>{title}</Text>
  </Pressable>;
}
function Summary({ sale }: { sale: SaleSummary }) {
  return <>
    <Text selectable style={styles.reference}>Venta {sale.id}</Text>
    <Text style={[styles.state, sale.state === 'CONFIRMADA' && { color: colors.success },
      sale.state === 'PENDIENTE' && { color: colors.warning }]}>{sale.state}</Text>
    <Text style={styles.price}>{displayPrice(sale.total)}</Text>
    <Text style={styles.copy}>Responsable: {sale.responsible.displayName} ({sale.responsible.username})</Text>
    <Text style={styles.copy}>Registrada: {displaySaleDate(sale.createdAt)}</Text>
    <Text style={styles.copy}>{sale.payment ? `${paymentLabel(sale.payment)} · ${sale.payment.state}` : 'Sin pago registrado'}</Text>
  </>;
}
const blockers = { PRODUCT_INACTIVE: 'Producto inactivo', INSUFFICIENT_STOCK: 'Stock insuficiente', CONSOLIDATION_FAILED: 'No se pudo completar la confirmación' };
export function SalesScreen({ session, user, base, onBack }: { session: SessionStore; user: User; base: string; onBack: () => void }) {
  const [filter] = useState<SaleFilter>(() => ({ from: registrationDay(), through: registrationDay(), state: '' }));
  const [appliedFilter, setAppliedFilter] = useState(filter);
  const listCursor = useRef<string | null>(null);
  const [store] = useState(() => {
    const api = createSalesApi(base);
    return new SalesStore(query => session.read(token => api(token, query)), filter);
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [detailLines,setDetailLines]=useState<string|null>(null);
  const list = useRef<FlatList<SaleSummary | SaleLine>>(null);
  useEffect(() => { void store.load(); return store.dispose; }, [store]);
  useEffect(() => { list.current?.scrollToOffset({ offset: 0, animated: false }); }, [state.query]);
  const ready = state.kind === 'ready' ? state.data : null;
  const page = ready?.kind === 'page' ? ready : null;
  const sale = ready?.kind === 'sale' ? ready.sale : null;
  const loading = state.kind === 'loading';
  const backList = () => { void store.load({ kind: 'list', filter: appliedFilter, after: listCursor.current }); };
  return <View style={styles.safe}>
    <FlatList ref={list} data={page?.sales ?? sale?.items ?? []} keyExtractor={item => 'productId' in item ? item.productId : item.id}
      contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={styles.stack}>
        <ListHeader title={state.query.kind === 'detail' ? 'Detalle de venta' : 'Ventas'} onBack={onBack} disabled={loading} refresh={() => { void store.refresh(); }} />
        <Text style={styles.copy}>{user.role === 'ADMINISTRADOR' ? 'Administrador' : 'Cajero'} · Todos los responsables.</Text>
        {state.query.kind === 'list' ? <ListFilters prefix="sales" applied={appliedFilter} initial={filter}
          hint="Fecha de registro." disabled={loading}
          options={[['', 'Todas'], ['PENDIENTE', 'Pendientes'], ['CONFIRMADA', 'Confirmadas'], ['CANCELADA', 'Canceladas'], ['ANULADA', 'Anuladas']]}
          apply={next => {
            setAppliedFilter(next);
            void store.load({ kind: 'list', filter: next, after: null });
          }} /> : <Button title="Volver al listado" onPress={backList} />}
        {loading && <Text accessibilityLiveRegion="polite" style={styles.notice}>Consultando al servidor…</Text>}
        {state.kind === 'error' && <View style={styles.notice}><Text accessibilityLiveRegion="assertive" style={{ color: colors.error }}>{state.message}</Text>
          <Text style={styles.copy}>Lectura no actualizada. No se muestran datos anteriores.</Text></View>}
        {state.kind === 'ready' && <Text accessibilityLiveRegion="polite" style={styles.copy}>Consultado a las {state.readAt}.</Text>}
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
              <Text style={styles.copy}>{sale.payment.receivedAt ? `${sale.payment.method === 'EFECTIVO' ? 'Recepción declarada' : sale.payment.simulated ? 'Aprobación simulada' : 'Aprobación verificada'}: ${displaySaleDate(sale.payment.receivedAt)}` : sale.payment.method === 'EFECTIVO' ? 'Sin recepción de efectivo declarada.' : 'Sin aprobación externa acreditada.'}</Text>
            </> : <Text style={styles.copy}>No hay pago registrado.</Text>}
            {sale.payment?.external && <>
              <Text style={styles.copy}>{externalStatusLabel(sale.payment.external.status)}</Text>
              {!!sale.payment.external.monitoring && <Text style={styles.copy}>{monitoringLabel(sale.payment.external.monitoring)}</Text>}
              <Text style={styles.copy}>{sale.payment.simulated ? 'Última comprobación simulada' : 'Última comprobación con el proveedor'}: {sale.payment.external.lastCheckedAt ? displaySaleDate(sale.payment.external.lastCheckedAt) : 'Sin comprobación acreditada.'}</Text>
              <Text style={styles.copy}>{sale.payment.external.resourceOccupied ? 'Recurso ocupado por esta operación.' : 'Recurso liberado con evidencia.'} Consultar solo lee SGCI.</Text>
              {sale.payment.external.requiresAdministrator && <Text style={styles.notice}>
                {sale.payment.external.incident === 'LATE_APPROVAL'
                  ? 'Requiere revisión administrativa: aprobación tardía contradictoria. No vuelvas a cobrar.'
                  : 'Point requiere revisión administrativa. El pago sigue pendiente y la terminal permanece ocupada.'}
              </Text>}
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
            <Text style={styles.copy}>{sale.assistedFiscal?.registered?'Factura registrada.':sale.fiscalObligation === 'PENDIENTE' ? 'Obligación fiscal pendiente.' : 'Sin obligación fiscal registrada.'}</Text>
            {sale.assistedFiscal ? <><FiscalPage session={session} url={base+'/fiscal/sales/'+sale.id} valid={validAssistedSale}>{s=><>
              {s.training && <Text style={styles.notice}>Ensayo sintético sin validez fiscal</Text>}
              <Text style={styles.copy}>Emisor · {s.issuer?.name??'Pendiente'} · {s.issuer?.identity}</Text>
              <Text style={styles.copy}>Receptor · {s.recipient?.name??'Pendiente'} · {s.recipient?.identity}</Text>
              <Text style={styles.copy}>Base {s.amounts.base} · IVA {s.amounts.vat} · Total ARS {s.total}</Text>
              {s.lines.map(l=><Text style={styles.copy} key={l.product}>{l.quantity} × {l.name} · Base {l.base} · IVA {l.vat} · ARS {l.gross}</Text>)}
              {s.state==='ANULADA' && <Text style={styles.copy}>Venta anulada · Stock restituido</Text>}</>}</FiscalPage>
              <FiscalPage key={sale.id} session={session} url={base+'/fiscal/sales/'+sale.id+'/history'} valid={validExternalHistory}>{page=><>
              {!page.documents.length && <Text style={styles.copy}>Sin comprobantes registrados.</Text>}
              {page.documents.map(d=><View key={d.id}><Text style={styles.copy}>{d.kind} {d.class} · {d.point}-{d.number} · ARS {d.amount}</Text>
                <Text style={styles.copy}>{assistedOrigin(d.training)} · {d.actor} · {displaySaleDate(d.registeredAt)}</Text>
                <Text style={styles.copy}>Emisión {d.date}{d.cae && ' · CAE '+d.cae}</Text><Text style={styles.copy}>{d.issuer.name} ({d.issuer.identity}) · {d.recipient.name} ({d.recipient.identity})</Text>
                {d.original && <Text style={styles.copy}>Factura original · {d.original}</Text>}{d.previous && <Text style={styles.copy}>Corrige · {d.previous} · {d.reason}</Text>}</View>)}
              </>}</FiscalPage></> : sale.fiscalSimulation ? <>
              <Text style={styles.notice}>{sale.fiscalSimulation.label}</Text>
              <FiscalPage key={sale.id} session={session} url={base+'/sales/'+sale.id+'/fiscal/documents'} valid={validDocuments}>{page=><>
              {!page.documents.length && <Text style={styles.copy}>Sin gestiones de ensayo.</Text>}
              {page.documents.map(d=><View key={d.id}>
                <Text style={styles.copy}>{d.kind} {d.class} · Ensayo {d.number} · {d.state}</Text>
                <Text style={styles.copy}>{d.snapshot.issuer.name} ({d.snapshot.issuer.identity}) · {d.snapshot.recipient.name} ({d.snapshot.recipient.identity}, {d.snapshot.recipient.condition})</Text>
                <Text style={styles.copy}>Base {d.snapshot.amounts.base} · IVA {d.snapshot.amounts.vat} · Total ARS {d.snapshot.amounts.gross}</Text>
                <Text style={styles.copy}>Gestión {d.id} · {displaySaleDate(d.createdAt)}</Text>
                {d.originalId && <Text style={styles.copy}>Factura original: {d.originalId}</Text>}{d.previousId && <Text style={styles.copy}>Corrige: {d.previousId}</Text>}
                <Button title="Renglones históricos" onPress={()=>setDetailLines(detailLines===d.id?null:d.id)}/>
                {detailLines===d.id && <FiscalPage session={session} url={base+'/sales/'+sale.id+'/fiscal/documents/'+d.id+'/lines'} valid={validLines}>{p=><>
                  {p.lines.map(l=><Text style={styles.copy} key={l.product}>{l.quantity} × {l.name} ({l.code}) · Base {l.base} · IVA {l.vat} · Total {l.gross}</Text>)}
                </>}</FiscalPage>}
              </View>)}
              </>}</FiscalPage>
              {sale.fiscalSimulation.closure && <Text>Stock restituido · {displaySaleDate(sale.fiscalSimulation.closure.recordedAt)}</Text>}
            </> : <Text style={styles.copy}>Sin comprobante almacenado.</Text>}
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
      </View> : <CommercialRow testID={`Ver venta ${item.id}`} title={item.state} amount={displayPrice(item.total)}
        description={`${displaySaleDate(item.createdAt)} · ${item.responsible.displayName}\n${item.payment ? paymentLabel(item.payment) + ' · ' + item.payment.state : 'Sin pago registrado'}`}
        onPress={() => {
          if (state.query.kind !== 'list') return;
          listCursor.current = state.query.after;
          void store.load({ kind: 'detail', id: item.id, after: null, revisionId: null });
        }} />}
      />
  </View>;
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
