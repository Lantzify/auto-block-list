using System.Runtime.Serialization;

namespace AutoBlockList.Dtos
{
    public class ConvertCounts
    {
        [DataMember]
        public int NeedConverting { get; set; }

        [DataMember]
        public int Total { get; set; }
    }
}
