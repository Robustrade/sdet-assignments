export interface CustomerRepository {
  exists(customerId: string): boolean;
}
