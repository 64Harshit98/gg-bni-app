import Sales from './Sales';
import FreeBillGate from '../../../Components/plan/FreeBillGate';

/** The Sales route: the free plan's bill limit wraps the billing screen. */
const SalesPage = () => (
    <FreeBillGate>
        <Sales />
    </FreeBillGate>
);

export default SalesPage;
