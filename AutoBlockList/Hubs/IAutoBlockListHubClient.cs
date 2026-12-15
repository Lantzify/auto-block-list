namespace AutoBlockList.Hubs
{
    public interface IAutoBlockListHubClient
    {
        void AddReport<TObject>(TObject item);
        void CurrentTask<TObject>(TObject item);
        void UpdateStep<TObject>(TObject item);
        void UpdateItem<TObject>(TObject item);
        void SetTitle<TObject>(TObject item);
        void SetSubTitle<TObject>(TObject item);
        /// <summary>Sets how many pages a run converts. Implementers written before this existed ignore it.</summary>
        void SetTotal<TObject>(TObject item) { }
        void Done<TObject>(TObject item);
        /// <summary>Tells the client the run is over. Implementers written before this existed ignore it.</summary>
        void Done() { }
    }
}